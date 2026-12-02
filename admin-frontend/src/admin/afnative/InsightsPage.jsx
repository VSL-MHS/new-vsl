import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import Select from '../Select.jsx'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
// Ad Farmer's own logic and pieces, imported (not copied) — the old tab was adfarmer/views/Why.jsx.
import { BUDGET_WORD, COMPARES, CostByDay, DayCurve, Finding, Matrix, SpendByHour, money, useRailMetrics } from '../adfarmer/views/Why.jsx'
import { GRID_DAYS } from '../adfarmer/views/Why.jsx'
import { basisPhrase, clockOf, minuteNow } from '../adfarmer/lib/why.js'
import { LADDER_RULES } from '../adfarmer/lib/ladder.js'
import { metricRows, metricTotals, sumTotals } from '../adfarmer/lib/metrics.js'
import { familyOf } from '../adfarmer/lib/creatives.js'
import { numPart, setLabel } from '../adfarmer/lib/model.js'
import { todayIso } from '../adfarmer/lib/daterange.js'
import BumpChart from '../adfarmer/ui/bumpchart.jsx'
import RailPanel from '../adfarmer/ui/railpanel.jsx'
import { Sheet, isPhone } from '../adfarmer/ui/sheet.jsx'
import AdPreview from '../adfarmer/ui/adpreview.jsx'
import { Empty, Fold, cx, useLocalToggle, useMinute } from '../adfarmer/ui/bits.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Insights, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   The run-in, today hour by hour (leads, CPL day by day, spend by the hour), the ad-set
   tables, every ad × every metric, and what changed — with the side panel for whatever is
   pressed. Figures from the server, worked out with the old tab's own functions
   (adfarmer/lib/figures.js): GET /af/api/figures/insights for the page at this minute (the
   ads, stills and families once, then only the model each minute), /figures/bump for the
   run-in's lines, /figures/rail for the side panel. Spend by the hour is the old chart as
   it was (its own /spend/hourly). */

const AGAINST_KEY = 'adfarmer.insightsAgainst'
const readAgainst = () => { try { return localStorage.getItem(AGAINST_KEY) || 'weekday' } catch { return 'weekday' } }

export default function InsightsPage() {
  // An ad opened from the panel goes to Ads Data on that ad, as before (App's openAdData).
  const onOpenAd = (ad) => {
    const n = String((typeof ad === 'string' ? ad : ad?.number) || '').toUpperCase()
    if (!n) return
    try { window.__afAdsDataSeed = n } catch { /* */ }
    window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: 'adsdata' }))
  }
  const [metaOn, setMetaOn] = useState(false)
  useEffect(() => { afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false)) }, [])
  const [regTick, setRegTick] = useState(0)
  const now = useMinute()
  const minute = minuteNow(now)
  const today = todayIso()
  const railRef = useRailMetrics()
  const [against, setAgainstState] = useState(readAgainst)
  const setAgainst = (v) => { setAgainstState(v); try { localStorage.setItem(AGAINST_KEY, v) } catch { /* private mode */ } }
  const [compare, setCompare] = useState('3v7')
  const [liveOnly, setLiveOnly] = useState(true)
  const [gridSpan, setGridSpan] = useState(14)
  const [gridQuery, setGridQuery] = useState('')
  const [playing, setPlaying] = useState(null)
  const [answerOpen, setAnswerOpen] = useLocalToggle('adfarmer.insightsAnswerOpen', false)
  const [bumpLevel, setBumpLevel] = useState('ad')
  const [bumpMeasure, setBumpMeasure] = useState('paid')
  const [bumpDays, setBumpDays] = useState(14)
  const [bumpEnd, setBumpEnd] = useState('top')
  const [subject, setSubject] = useState(null)
  const pickAd = (code) => setSubject(code ? { kind: 'ad', code: String(code).toUpperCase() } : null)
  const pickSet = (code) => setSubject(code ? { kind: 'adset', code: String(code).toUpperCase() } : null)
  const pickDay = (iso) => setSubject(iso ? { kind: 'day', iso } : null)

  // The page: the parts that hold still (ads, stills, families) once, the model every minute.
  const [fixed, setFixed] = useState(null)
  const [model, setModel] = useState(undefined)
  const [err, setErr] = useState('')
  const haveFixed = useRef(false)
  useEffect(() => {
    let alive = true
    const parts = haveFixed.current ? 'model' : 'all'
    afApi.figures('insights', { minute, against, compare, live: liveOnly ? '1' : '0', grid: gridSpan, parts })
      .then((r) => {
        if (!alive) return
        if (parts === 'all') { haveFixed.current = true; setFixed({ reg: r.reg, facts: r.facts, families: r.families, currency: r.currency }) }
        setModel(r.model)
        setErr('')
      })
      .catch((e) => alive && setErr(e.message || 'Could not load Insights'))
    return () => { alive = false }
  }, [minute, against, compare, liveOnly, gridSpan, regTick])
  // Somebody changed the register (a new ad, a renamed set): the fixed parts are read again.
  useEffect(() => {
    const again = () => { haveFixed.current = false; setRegTick((n) => n + 1) }
    window.addEventListener('af:register-changed', again)
    return () => window.removeEventListener('af:register-changed', again)
  }, [])

  const [series, setSeries] = useState(null)
  useEffect(() => {
    let alive = true
    afApi.figures('bump', { days: bumpDays, level: bumpLevel, measure: bumpMeasure, end: bumpEnd, live: liveOnly ? '1' : '0' })
      .then((r) => alive && setSeries(r)).catch(() => alive && setSeries(null))
    return () => { alive = false }
  }, [bumpDays, bumpLevel, bumpMeasure, bumpEnd, liveOnly, today])

  const [rail, setRail] = useState(null)
  const subjectKey = subject ? `${subject.kind}:${subject.code || subject.iso}` : ''
  useEffect(() => {
    if (!subject) { setRail(null); return undefined }
    let alive = true
    setRail(null)
    afApi.figures('rail', { kind: subject.kind, code: subject.code || '', iso: subject.iso || '', days: bumpDays })
      .then((r) => alive && setRail({ key: subjectKey, ...r })).catch(() => alive && setRail({ key: subjectKey, read: null }))
    return () => { alive = false }
  }, [subjectKey, bumpDays]) // eslint-disable-line react-hooks/exhaustive-deps

  const currency = fixed?.currency || 'INR'
  const data = fixed?.reg || null
  const gridDays = GRID_DAYS.includes(gridSpan) ? gridSpan : 14
  const needle = gridQuery.trim().toLowerCase()
  // The search, as before: a number means that ad; its copies come with it, and their sum.
  const gridRows = useMemo(() => {
    if (!needle) return model?.grid || []
    const rows = model?.grid || []
    const text = (r) => `${r.ad?.number || ''} ${r.ad?.adName || ''} ${r.label || ''}`.toLowerCase()
    const asNumber = /^\d+$/.test(needle) ? Number(needle) : null
    const byNumberExact = asNumber == null ? [] : rows.filter((r) => r.ad && numPart(r.ad.number) === asNumber)
    const hits = byNumberExact.length ? byNumberExact : rows.filter((r) => text(r).includes(needle))
    const families = fixed?.families || []
    const byNumber = new Map((model?.gridAll || model?.grid || []).filter((r) => r.ad).map((r) => [String(r.ad.number).toUpperCase(), r]))
    const adsByNumber = new Map((data?.ads || []).map((a) => [String(a.number || '').toUpperCase(), a]))
    const out = []
    const seen = new Set()
    const doneFamily = new Set()
    hits.forEach((hit) => {
      const family = hit.ad ? familyOf(families, hit.ad.number) : null
      const numbers = family?.numbers?.length ? family.numbers : [String(hit.ad?.number || '').toUpperCase()]
      const key = numbers.join('|')
      if (doneFamily.has(key)) return
      doneFamily.add(key)
      const hitNumber = String(hit.ad?.number || '').toUpperCase()
      const kin = []
      const took = new Set()
      ;[hitNumber, ...numbers].forEach((n) => {
        if (!n || took.has(n)) return
        took.add(n)
        const row = byNumber.get(n)
        if (row) { kin.push(row); return }
        const ad = adsByNumber.get(n)
        if (!ad) return
        const empty = metricTotals([], {})
        kin.push({ key: `absent:${n}`, label: n, ad, totals: empty, metrics: metricRows(empty, null, { days: gridDays }), absent: true })
      })
      kin.forEach((r) => { if (seen.has(r.key)) return; seen.add(r.key); out.push({ ...r, copy: String(r.ad?.number || '').toUpperCase() !== hitNumber }) })
      if (kin.length > 1) {
        const totals = sumTotals(kin.map((r) => r.totals))
        out.push({ key: `together:${key}`, label: `All ${kin.length} copies`, ad: null, together: kin.map((r) => r.label), totals, metrics: metricRows(totals, null, { days: gridDays }) })
      }
    })
    return out
  }, [needle, model, fixed, data, gridDays])

  if (err && model === undefined) return <div className="afn"><p className="afn-err">{err}</p></div>
  if (model === undefined || !data) return <div className="afn"><Loader /></div>
  if (!model) return <div className="afn"><section className="why"><Empty>Import the leads sheet and this page can tell you what changed.</Empty></section></div>

  const { pace, curve, proj, cost, sets, perDay, list, grid, gridWin } = model
  const pinned = list.filter((f) => f.key === 'pace')
  const others = list.filter((f) => f.key !== 'pace')
  const shown = [...pinned, ...others.slice(0, 3 - pinned.length)]
  const rest = others.slice(Math.max(0, 3 - pinned.length))
  const fmt = (v) => `${currency === 'INR' ? '₹' : ''}${Math.round(v).toLocaleString('en-IN')}`
  const railReady = subject && rail && rail.key === subjectKey
  const railBody = !subject ? (
    <RailPanel subject={null} data={data} leadRows={[]} spendRows={[]} />
  ) : !railReady ? (
    <div className="adpanel adpanel--empty"><Loader /></div>
  ) : (
    <RailPanel subject={subject} data={data} leadRows={[]} spendRows={[]} adFacts={fixed.facts} days={bumpDays} today={today} metaOn={metaOn} fmt={fmt}
      onPlay={setPlaying} onOpenAd={onOpenAd} onPick={pickAd} onClose={() => setSubject(null)} read={rail.read} streak={rail.streak || null} />
  )
  const railSheet = Boolean(subject) && isPhone()

  return (
    <div className="afn">
      <section className="why" ref={railRef}>
        <div className="why__split">
          <div className="why__main">
            <header className="page-head">
              <div>
                <h2 className="page-head__title">Insights</h2>
                <p className="page-head__sub whyline1" title="What changed, worked out from the rows already in the register — nothing here is a new pull.">
                  Worked out from the register · read at {clockOf(minute)}
                </p>
              </div>
              <div className="why__controls">
                <label className="whypick" title="What today's hour-by-hour chart is compared with: the same weekday, or the plain run of days. It also moves the ad set table under the chart.">
                  <span>today vs</span>
                  <Select value={against} onChange={(e) => setAgainst(e.target.value)}>
                    <option value="weekday">the same weekday</option>
                    <option value="7">the last 7 days</option>
                    <option value="14">the last 14 days</option>
                  </Select>
                </label>
                <label className="whypick" title="The two windows the What changed section, the metric table and the movers are worked out from. It does not touch the hour-by-hour chart.">
                  <span>changes vs</span>
                  <Select value={compare} onChange={(e) => setCompare(e.target.value)}>
                    {COMPARES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </Select>
                </label>
              </div>
            </header>
            {err && <p className="afn-err">{err}</p>}

            <div className="panel panel--pad stack why__panel">
              <div>
                <h3 className="section-title">The run-in</h3>
                <p className="whynote" title="Every ad a line, its height its place in the table on that day, counted up from the start of the window. The crossings are the point: where one ad went past another, and when.">
                  Each ad is a line; where two cross, one ad passed the other.
                </p>
              </div>
              {series ? (
                <BumpChart series={series} days={bumpDays} measure={bumpMeasure} level={bumpLevel} end={bumpEnd}
                  onDays={setBumpDays} onMeasure={setBumpMeasure} onLevel={setBumpLevel} onEnd={setBumpEnd}
                  onPick={(code) => (bumpLevel === 'adset' ? pickSet(code) : pickAd(code))}
                  picked={subject && (subject.kind === 'ad' || subject.kind === 'adset') ? subject.code : null} fmt={fmt} />
              ) : <Loader />}
            </div>

            <div className="panel panel--pad stack why__panel">
              <div>
                <h3 className="section-title">Today, hour by hour</h3>
                <p className="whynote" title="Against the same minute on each of the comparison days — not against their totals, which is what makes a normal morning look like a disaster. Cost is day by day: Meta reports spend by the day, not the hour.">
                  Compared with the same minute on {basisPhrase(pace)}.
                </p>
              </div>
              <div className="whyline">
                <span className="whyline__big">{pace.today}</span>
                <span className="whyline__unit">{pace.label} by {clockOf(minute)}</span>
                <span className={cx('whyline__verdict', `is-${pace.verdict}`)}>
                  {pace.verdict === 'slowest' ? `slowest of ${basisPhrase(pace)}`
                    : pace.verdict === 'behind' ? `${pace.gap} behind the usual`
                      : pace.verdict === 'best' ? `best of ${basisPhrase(pace)}`
                        : pace.verdict === 'ahead' ? `${Math.abs(pace.gap)} ahead of the usual`
                          : 'exactly the usual'}
                </span>
                <span className="whyline__band">
                  usually <b>{pace.median}</b> by now · {basisPhrase(pace)} ran <b>{pace.low}</b>–<b>{pace.high}</b> · yesterday{' '}
                  <b>{pace.yesterday ?? '—'}</b>
                  {proj && <> · likely to end the day with <b>~{proj.end}</b> in total</>}
                </span>
              </div>
              <div className="whycharts">
                <div className="whycharts__cell">
                  <h4 className="whycharts__title">Leads, hour by hour</h4>
                  <DayCurve curve={curve} minute={minute} label={pace.label} pace={pace} proj={proj}
                    tone={['slowest', 'behind'].includes(pace.verdict) ? 'bad' : ['ahead', 'best'].includes(pace.verdict) ? 'good' : 'flat'} />
                </div>
                <div className="whycharts__cell">
                  <h4 className="whycharts__title">CPL, day by day</h4>
                  <CostByDay cost={cost} currency={currency} onPick={pickDay} picked={subject?.kind === 'day' ? subject.iso : null} />
                </div>
                <div className="whycharts__cell">
                  <h4 className="whycharts__title">Spend, hour by hour</h4>
                  <SpendByHour currency={currency} />
                </div>
              </div>

              {!!sets.length && (
                <Fold label="Ad set by ad set" count={sets.length}>
                  <table className="whytable">
                    <thead><tr><th>Ad set</th><th className="num">By now</th><th className="num">Usually</th><th className="num">Short by</th><th /></tr></thead>
                    <tbody>
                      {sets.slice(0, 8).map((s) => (
                        <tr key={s.key}
                          className={cx(s.gap > 0 && s.median >= 1 && 'is-short', s.set && 'is-pickable', s.set && subject?.kind === 'adset' && subject.code === String(s.set.number).toUpperCase() && 'is-picked')}
                          onClick={s.set ? () => pickSet(s.set.number) : undefined}>
                          <td className="whytable__name">{s.set ? setLabel(s.set) : 'Leads naming no ad'}</td>
                          <td className="num" data-label="By now">{s.today}</td>
                          <td className="num" data-label="Usually">{s.median}</td>
                          <td className="num" data-label="Short by">{s.gap > 0 ? s.gap : '—'}</td>
                          <td className="whytable__spark"><span className="whytable__fill" style={{ width: `${Math.min(100, (s.today / Math.max(1, s.median || s.today)) * 100)}%` }} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Fold>
              )}

              {!!perDay.length && (
                <Fold label="A day, ad set by ad set" count={perDay.length}>
                  <table className="whytable">
                    <thead><tr><th>Ad set</th><th className="num">Leads a day</th><th className="num">Opt-ins a day</th><th className="num">Spend a day</th><th className="num">Its CPL</th><th className="num">Days</th><th>Do next</th></tr></thead>
                    <tbody>
                      {perDay.slice(0, 10).map((s) => (
                        <tr key={s.key}
                          className={cx(s.set && 'is-pickable', s.set && subject?.kind === 'adset' && subject.code === String(s.set.number).toUpperCase() && 'is-picked')}
                          onClick={s.set ? () => pickSet(s.set.number) : undefined}>
                          <td className="whytable__name">{s.set ? setLabel(s.set) : 'Leads naming no ad'}</td>
                          <td className="num" data-label="Leads a day">{s.leadsPerDay}</td>
                          <td className="num" data-label="Opt-ins a day">{s.optInsPerDay}</td>
                          <td className="num" data-label="Spend a day">{money(s.spendPerDay, currency)}</td>
                          <td className={cx('num', s.cpl == null && 'num--nil')} data-label="Its CPL">{s.cpl == null ? '—' : money(s.cpl, currency)}</td>
                          <td className="num" data-label="Days" title={`Averaged over the ${s.days} day${s.days === 1 ? '' : 's'} this set ran in the last 7`}>{s.days}</td>
                          <td className="whybudget" data-label="Do next" title={s.why}>
                            <span className={cx('whybudget__chip', `is-${s.action}`)}>{BUDGET_WORD[s.action]}</span>
                            {s.action === 'stop' ? <b className="whybudget__to">off</b>
                              : s.nextPerDay !== s.spendPerDay ? (<><b className="whybudget__to">{money(s.nextPerDay, currency)}</b><i className="whybudget__note"> a day{s.extraLeads ? ` · about ${s.extraLeads} more leads` : ''}</i></>)
                                : <i className="whybudget__note">as it is</i>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="whynote"
                    title={`The last seven whole days, today left out. Each figure is that set's own total over the days it ran. What to do next is your own rule — under ${money(LADDER_RULES.winCpl, currency)} a lead is a winner, over ${money(LADDER_RULES.poorCpl, currency)} is not worth running. A quarter more at a time on purpose: cost per lead rises as a set is pushed, so the figures beside it are the best case, not a forecast.`}>
                    Last seven whole days, today left out · winner under {money(LADDER_RULES.winCpl, currency)}, poor over{' '}{money(LADDER_RULES.poorCpl, currency)} a lead.
                  </p>
                </Fold>
              )}
            </div>

            <div className="panel panel--pad stack why__panel">
              <div className="whygrid__head">
                <div>
                  <h3 className="section-title">Every ad, every metric</h3>
                  <p className="whynote" title="Totals for the window, not a daily rate — a look at how things stand rather than a comparison. Every cell is coloured against your own bands.">
                    {gridWin.from} to {gridWin.to} · window totals
                  </p>
                </div>
                <div className="whygrid__tools">
                  <label className="whygrid__search">
                    <Search size={12} aria-hidden="true" />
                    <input type="search" value={gridQuery} placeholder="Find an ad" aria-label="Find an ad by number or name" onChange={(e) => setGridQuery(e.target.value)} />
                  </label>
                  <div className="whyseg" role="group" aria-label="Window">
                    {GRID_DAYS.map((d) => <button key={d} type="button" className={cx('whyseg__b', gridDays === d && 'is-on')} onClick={() => setGridSpan(d)}>{d}d</button>)}
                  </div>
                  <div className="whyseg" role="group" aria-label="Which ads">
                    {[{ k: true, label: 'Active' }, { k: false, label: 'All' }].map((o) => (
                      <button key={String(o.k)} type="button" className={cx('whyseg__b', liveOnly === o.k && 'is-on')} onClick={() => setLiveOnly(o.k)}>{o.label}</button>
                    ))}
                  </div>
                </div>
              </div>
              <Matrix rows={gridRows} currency={currency} onPlay={setPlaying} onPick={pickAd} picked={subject?.kind === 'ad' ? subject.code : null}
                query={gridQuery} total={grid.length} adFacts={fixed.facts} />
            </div>

            <div className="whyanswer">
              <button type="button" className="whyanswer__tab" onClick={() => setAnswerOpen(!answerOpen)} aria-expanded={answerOpen}>
                <ChevronRight size={13} />
                {answerOpen ? 'Hide what changed' : 'What changed'}
                <b>{list.length}</b>
                {!answerOpen && list[0] && <i>{list[0].headline}</i>}
              </button>
            </div>
            <div className="why__findings" hidden={!answerOpen}>
              {list.length ? (
                <>
                  {shown.map((f) => <Finding key={f.key} f={f} currency={currency} />)}
                  {!!rest.length && (
                    <Fold label="More that moved" count={rest.length}>
                      <div className="why__findings">{rest.map((f) => <Finding key={f.key} f={f} currency={currency} />)}</div>
                    </Fold>
                  )}
                </>
              ) : <Empty>Nothing has moved enough to be worth reporting.</Empty>}
            </div>
            {playing && <AdPreview ad={playing} onClose={() => setPlaying(null)} />}
          </div>

          {railSheet ? (
            <Sheet label="The ad" onClose={() => setSubject(null)}>{railBody}</Sheet>
          ) : (
            <aside className={cx('why__rail', !subject && 'is-empty')}>{railBody}</aside>
          )}
        </div>
      </section>
    </div>
  )
}
