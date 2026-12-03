import React, { useEffect, useMemo, useState } from 'react'
import AfPhoneFilter, { onOff, yes } from './AfPhoneFilter.jsx'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
// Ad Farmer's own logic and pieces, imported (not copied) — the old Results tab was
// adfarmer/views/Performance.jsx.
import { ROAS_OK } from '../adfarmer/lib/roas.js'
import { rate } from '../adfarmer/lib/leads.js'
import { costMetrics } from '../adfarmer/lib/spend.js'
import { madeOn, countDays } from '../adfarmer/lib/daterange.js'
import { splitByCode } from '../adfarmer/lib/splits.js'
import { setLabel } from '../adfarmer/lib/model.js'
import { addIgnored, removeIgnored } from '../adfarmer/lib/ignored.js'
import { applyBackfill } from '../adfarmer/lib/backfill.js'
import { GENDERS, GENDER_LABELS, shareOf } from '../adfarmer/lib/gender.js'
import { SYNC_MINUTES, minutesSince } from '../adfarmer/lib/sync.js'
import { WINDOW_TONE, missingFields, readWindow } from '../adfarmer/lib/metawindow.js'
import Score from '../adfarmer/ui/score.jsx'
import PageSplit from '../adfarmer/ui/pagesplit.jsx'
import AdPreview from '../adfarmer/ui/adpreview.jsx'
import { AdStreak } from '../adfarmer/ui/streak.jsx'
import { CodeRail, Modal, StatusChip } from '../adfarmer/ui/bits.jsx'
import LeadList from '../adfarmer/views/LeadList.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Results, rebuilt as a native admin page (rebuild phase 3, 2026-11-26).
   The campaign ▸ ad set ▸ ad tree with spend, opt-ins, leads, CPL, sales, value, ROAS
   and score; the summary tiles (Spend · Leads · CPL · Tripwire · Programme L1 / L2 /
   L1 & L2 / All · ROAS); where the leads came from; sales no ad can be credited with;
   unmatched / ignored ads and the rebuild-from-the-sheet review; the WhatsApp ads;
   leads by gender (+ name review); and every opt-in. Figures from the server
   (GET /af/api/figures/results → adfarmer/lib/figures.js resultsFigures), worked out
   with the old tab's own code. Register changes (ignore, names, rebuild) go through
   afApi.editRegister with Ad Farmer's own functions. */

const cx = (...a) => a.filter(Boolean).join(' ')
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`)
const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const LS = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch { return d } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* */ } } }
function useStored(key, init) {
  const [v, setV] = useState(() => LS.get(key, init))
  return [v, (next) => setV((prev) => { const n = typeof next === 'function' ? next(prev) : next; LS.set(key, n); return n })]
}

function SumTile({ label, value, tone, sub, title }) {
  return (
    <div className="afn-tile" title={title}>
      <span className="afn-tile__label">{label}</span>
      <span className={cx('afn-tile__value', tone && `afn-tile__value--${tone}`)}>{value}</span>
      {sub ? <span className="afn-tile__sub">{sub}</span> : null}
    </div>
  )
}
const SalesBadge = ({ n }) => <span><span className="salepill">{n}</span> sale{n === 1 ? '' : 's'}</span>

function MetaWindow({ meta }) {
  const w = readWindow(meta)
  const gone = missingFields(meta)
  if (!w) return null
  return (
    <p className={cx('afn-sub', WINDOW_TONE[w.state] && `afn-meta--${WINDOW_TONE[w.state]}`)}>
      <span title="The window the last Meta sync asked for, counted on the ad account's own calendar">
        Meta read {w.since} to {w.until}{w.timezone ? ` · ${w.timezone}` : " · this server's own calendar"}{w.state !== 'current' && ` · today there is ${w.today}`}
      </span>
      {w.says && <em className="afn-meta-says"> {w.says}</em>}
      {gone && <em className="afn-meta-says" title={gone.map((g) => g.field).join('\n')}> Meta sent nothing for {gone.map((g) => g.says).join(', ')} — those columns will read “—” until it does</em>}
    </p>
  )
}
function Freshness({ at }) {
  if (!at) return null
  const mins = minutesSince(at)
  const text = mins < 1 ? 'just now' : mins < 90 ? `${Math.round(mins)} min ago` : mins < 60 * 36 ? `${Math.round(mins / 60)} hr ago` : new Date(at).toLocaleDateString()
  return <span className={cx('afn-fresh', mins >= SYNC_MINUTES * 2 && 'is-stale')} title={new Date(at).toLocaleString()}>{text}</span>
}

function StatCells({ leads, spend, fmt, showFailed, verdict }) {
  const cost = costMetrics(spend, leads)
  const nil = (v) => cx('afn-num', !v && 'afn-nil')
  return (
    <>
      <td className={nil(cost.spend)}>{cost.spend ? fmt.format(cost.spend) : '—'}</td>
      <td className={cx('afn-num', leads?.leads ? 'afn-lead' : 'afn-nil')}>{leads?.leads || 0}</td>
      <td className={nil(leads?.created)}>{leads?.created || 0}</td>
      {showFailed && <td className={cx('afn-num', leads?.failed ? 'afn-bad' : 'afn-nil')}>{leads?.failed || 0}</td>}
      <td className={cx('afn-num', leads?.paid ? 'afn-good' : 'afn-nil')}>{leads?.paid || 0}</td>
      <td className={nil(cost.cpl)} title={cost.costPerCheckout ? `${fmt.format(cost.costPerCheckout)} per checkout started` : undefined}>{cost.cpl == null ? '—' : fmt.format(cost.cpl)}</td>
      <td className={cx('afn-num', !leads?.converted && 'afn-nil')}>{leads?.converted ? <span className="salepill">{leads.converted}</span> : 0}</td>
      <td className={nil(leads?.value)} title={leads?.value ? `${fmt.format(leads.revenue)} in 199s + ${fmt.format(leads.backend)} from ${leads.converted} conversions` : undefined}>{leads?.value ? fmt.format(leads.value) : '—'}</td>
      <td className={cx('afn-num', cost.roas == null ? 'afn-nil' : cost.roas >= ROAS_OK ? 'afn-good' : 'afn-bad')}>{cost.roas == null ? '—' : cost.roas.toFixed(2)}</td>
      <td><Score v={verdict} /></td>
    </>
  )
}

function FoldedCount({ shown, counts }) {
  if (!counts) return null
  return <span className="afn-muted afn-small"> · {counts.all} ad{counts.all === 1 ? '' : 's'}{counts.live ? ` · ${counts.live} live` : ' · none live'}{shown !== counts.all ? ` · ${shown} shown` : ''}</span>
}

function GenderMix({ counts, total }) {
  if (!total) return <span className="afn-gmix afn-gmix--empty" />
  return <span className="afn-gmix" aria-hidden="true">{GENDERS.map((g) => (counts[g].paid ? <span key={g} className={`afn-gseg afn-gseg--${g}`} style={{ width: `${(counts[g].paid / total) * 100}%` }} /> : null))}</span>
}

function NameReview({ split, overrides, onSet, onClose }) {
  const unknown = split.toCheck.filter((n) => n.gender === 'unknown')
  const unisex = split.toCheck.filter((n) => n.gender === 'unisex')
  const unreadable = split.totals.unknown.leads - unknown.reduce((s, n) => s + n.leads, 0)
  const mine = Object.entries(overrides || {}).sort((a, b) => a[0].localeCompare(b[0]))
  const group = (title, list, offerUnisex) => list.length > 0 && (
    <div className="afn-greview">
      <div className="afn-h3">{title} · {list.length} name{list.length === 1 ? '' : 's'}</div>
      {list.map((n) => (
        <div key={`${n.gender}:${n.given}`} className="afn-greview__row">
          <b>{titleCase(n.given)}</b>
          <span className="afn-muted">{n.paid} lead{n.paid === 1 ? '' : 's'} · {n.leads} opt-in{n.leads === 1 ? '' : 's'}</span>
          <span className="afn-actions">
            <button type="button" className="afn-btn afn-btn--sm" onClick={() => onSet(n.given, 'male')}>Male</button>
            <button type="button" className="afn-btn afn-btn--sm" onClick={() => onSet(n.given, 'female')}>Female</button>
            {offerUnisex && <button type="button" className="afn-btn afn-btn--sm" onClick={() => onSet(n.given, 'unisex')}>Either</button>}
          </span>
        </div>
      ))}
    </div>
  )
  return (
    <Modal title="Review names" onClose={onClose} wide>
      <p className="afn-muted">First names from the dates above that could not be read as male or female. Pick one and every opt-in with that first name in this funnel moves with it — now, and on every sync after.</p>
      {!unknown.length && !unisex.length && <p className="afn-muted">Every name in these dates has a gender.</p>}
      {group('Unknown', unknown, true)}
      {group('Unisex', unisex, false)}
      {unreadable > 0 && <p className="afn-muted">{unreadable} opt-in{unreadable === 1 ? ' is' : 's are'} only initials or blank, so there is no first name to set.</p>}
      {mine.length > 0 && (
        <div className="afn-greview">
          <div className="afn-h3">Set by you · {mine.length}</div>
          {mine.map(([given, g]) => (
            <div key={given} className="afn-greview__row">
              <b>{titleCase(given)}</b>
              <span className="afn-muted"><i className={`afn-gdot afn-gdot--${g}`} /> {GENDER_LABELS[g]}</span>
              <span className="afn-actions"><button type="button" className="afn-btn afn-btn--sm" onClick={() => onSet(given, null)}>Undo</button></span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

function GenderSplit({ split, overrides, onSet }) {
  const [open, setOpen] = useStored('adfarmer.genderOpen', false)
  const [reviewing, setReviewing] = useState(false)
  const paid = split.all.paid
  const toReview = (g) => split.toCheck.filter((n) => n.gender === g).length
  return (
    <section className="afn-card">
      <button type="button" className="afn-setname" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={cx('afn-caret', open && 'is-open')}>›</span> <b>Leads by gender</b>
        {!open && split.all.paid > 0 && <span className="afn-muted"> · {GENDERS.filter((g) => split.totals[g].paid > 0).map((g) => `${split.totals[g].paid} ${GENDER_LABELS[g].toLowerCase()}`).join(' · ')}</span>}
      </button>
      {open && (
        <p className="afn-muted">
          Read from each lead&apos;s first name, over the same dates as above — a best guess, so only totals. Unisex names could be either; Unknown is initials or a name not on the list.
          {split.unnamed > 0 && split.unnamed < split.all.leads && <> {split.unnamed} of these opt-ins have no name at all and count as Unknown.</>}
        </p>
      )}
      {!open ? null : !split.all.leads ? <p className="afn-muted">No opt-ins in these dates.</p> : split.unnamed === split.all.leads ? (
        <p className="afn-warn">
          <b>No names are coming in from the leads sheet for this funnel</b>, so there is nothing to read a gender from — all {split.all.leads} opt-ins in these dates arrived without one. Add a Name column to the tab this funnel syncs from (a first-name-only column is enough, and keeps full names out of the published feed), or map the name column under Update → Leads, and this fills in on the next sync.
        </p>
      ) : (
        <>
          <GenderMix counts={split.totals} total={paid} />
          <div className="afn-gtiles">
            {GENDERS.map((g) => {
              const t = split.totals[g]
              return (
                <div key={g} className="afn-gtile">
                  <span className="afn-muted"><i className={`afn-gdot afn-gdot--${g}`} /> {GENDER_LABELS[g]}</span>
                  <b className="afn-gval">{t.paid} <small className="afn-muted">leads · {pct(shareOf(t.paid, paid))}</small></b>
                  <span className="afn-muted afn-small">of {t.leads} opt-in{t.leads === 1 ? '' : 's'} · {pct(shareOf(t.paid, t.leads))} lead rate{t.converted > 0 && <> · {t.converted} programme</>}</span>
                  {(g === 'unknown' || g === 'unisex') && (toReview(g) > 0 || (g === 'unknown' && Object.keys(overrides || {}).length > 0)) && (
                    <button type="button" className="afn-btn afn-btn--sm" onClick={() => setReviewing(true)}>{toReview(g) > 0 ? `Review ${toReview(g)} name${toReview(g) === 1 ? '' : 's'}` : 'Names you set'}</button>
                  )}
                </div>
              )
            })}
          </div>
          <div className="afn-scroll">
            <table className="adm-table afn-table">
              <thead><tr><th>Ad set</th><th className="afn-num">Leads</th>{GENDERS.map((g) => <th key={g} className="afn-num">{GENDER_LABELS[g]}</th>)}<th>Mix of leads</th></tr></thead>
              <tbody>
                {split.sets.map((s) => (
                  <tr key={s.key || 'none'}>
                    <td>{s.adset ? setLabel(s.adset) : <span className="afn-nil">Opt-ins naming no ad</span>}</td>
                    <td className={cx('afn-num', s.all.paid ? 'afn-good' : 'afn-nil')}>{s.all.paid}</td>
                    {GENDERS.map((g) => (
                      <td key={g} className={cx('afn-num', !s[g].paid && 'afn-nil')} title={`${s[g].paid} leads of ${s[g].leads} opt-ins`}>
                        {s[g].paid}{s[g].paid > 0 && <span className="afn-muted afn-small"> {pct(shareOf(s[g].paid, s.all.paid))}</span>}
                      </td>
                    ))}
                    <td style={{ minWidth: 140 }}><GenderMix counts={s} total={s.all.paid} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {reviewing && <NameReview split={split} overrides={overrides} onSet={onSet} onClose={() => setReviewing(false)} />}
    </section>
  )
}

function Messaging({ m, fmt, days, onOpenAd }) {
  if (!m?.any) return null
  const rows = m.ads.length ? m.ads : m.sets
  const money = (v) => (v == null || !Number.isFinite(v) ? '—' : fmt.format(v))
  return (
    <section className="afn-card">
      <h3 className="afn-h3">Conversations, not leads</h3>
      <p className="afn-muted">Click-to-WhatsApp ads — retargeting or cold. They cannot take an opt-in or a ₹199, so they are left out of the score, Top and Poor and the ₹1,700 line. Here they are judged on what they are for: the conversations they started{days ? `, over the last ${days} days` : ''}. What each conversation became is recorded by the person who had it.</p>
      <div className="afn-seqmeta"><span><b>{money(m.all.spend)}</b> spent</span><span><b>{(m.all.conversations || 0).toLocaleString('en-IN')}</b> conversations</span><span><b>{money(m.all.costPer)}</b> each</span></div>
      {!rows.length ? <p className="afn-muted">No spend on the messaging ads in this window yet.</p> : (
        <div className="afn-scroll">
          <table className="adm-table afn-table">
            <thead><tr><th>{m.ads.length ? 'Ad' : 'Ad set'}</th><th className="afn-num">Spend</th><th className="afn-num" title="Conversations Meta says the ad started">Chats</th><th className="afn-num">Clicks</th><th className="afn-num">Per chat</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.ad ? <button type="button" className="afn-link" onClick={() => onOpenAd?.(r.ad.number)}><CodeRail name={r.label} size="sm" /></button> : <b>{r.label}</b>}{r.ad && <> <StatusChip status={r.ad.status} /></>}</td>
                  <td className="afn-num">{money(r.spend)}</td>
                  <td className="afn-num">{r.conversations || 0}</td>
                  <td className="afn-num">{r.clicks ?? '—'}</td>
                  <td className="afn-num">{money(r.costPer)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export default function ResultsPage({ onOpenAd }) {
  const [range, setRange] = useState({ from: '', to: '' })
  const [f, setF] = useState(null)
  const [err, setErr] = useState('')
  const [tick, setTick] = useState(0) // re-fetch after a change
  const [metaOn, setMetaOn] = useState(false)
  const [busy, setBusy] = useState('')
  const [said, setSaid] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [showBackfill, setShowBackfill] = useState(false)
  const [previewAd, setPreviewAd] = useState(null)
  const [collapsed, setCollapsed] = useState({})
  const [liveOnly, setLiveOnly] = useStored('adfarmer.liveOnly', false)
  const [deliveringOnly, setDeliveringOnly] = useStored('adfarmer.deliveringOnly', false)
  const [testOnly, setTestOnly] = useStored('adfarmer.testOnly', false)

  useEffect(() => {
    let live = true
    setErr('')
    afApi.figures('results', { from: range.from, to: range.to }).then((r) => live && setF(r)).catch((e) => live && setErr(e.message || 'Could not load Results'))
    return () => { live = false }
  }, [range.from, range.to, tick])
  useEffect(() => { afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false)) }, [])

  const fmt = useMemo(() => new Intl.NumberFormat('en-IN', { style: 'currency', currency: f?.currency || 'INR', maximumFractionDigits: 0 }), [f?.currency])
  const edit = async (fn, done) => {
    setBusy('saving'); setSaid('')
    try { await afApi.editRegister(fn); setTick((n) => n + 1); if (done) setSaid(done) } catch (e) { setSaid(e.message || 'Could not save') }
    setBusy('')
  }

  // The tree's switches (Live only, With data, Test sets) — the view's own composition.
  const tree = f?.tree || []
  const liveOf = (t) => t.filter((n) => n.adsets.some(({ ads }) => ads.some((a) => a.ad.status === 'Active')))
  const settledTree = useMemo(() => tree.map((n) => ({ ...n, adsets: n.adsets.filter((s) => s.source) })).filter((n) => n.adsets.length), [tree])
  const movedCount = useMemo(() => tree.reduce((n, node) => n + node.adsets.filter((s) => !s.source).length, 0), [tree])
  const baseTree = testOnly ? settledTree : tree
  const liveBase = useMemo(() => liveOf(baseTree), [baseTree])
  const campaignTree = liveOnly ? liveBase : baseTree
  const hiddenCount = baseTree.length - liveBase.length
  const hiddenSpend = useMemo(() => {
    if (!liveOnly || !hiddenCount) return 0
    const shown = new Set(liveBase.map((n) => n.campaign.id))
    return baseTree.filter((n) => !shown.has(n.campaign.id)).reduce((sum, n) => sum + (n.spend?.spend || 0), 0)
  }, [liveOnly, hiddenCount, baseTree, liveBase])
  const adsIn = (nodes) => nodes.reduce((n, c) => n + c.adsets.reduce((m, s) => m + s.ads.length, 0), 0)
  const deliveringTree = useMemo(() => {
    const keep = (a) => (a.leads?.leads || 0) > 0 || (a.spend?.spend || 0) > 0
    return campaignTree.map((n) => ({ ...n, adsets: n.adsets.map((s) => ({ ...s, ads: s.ads.filter(keep) })).filter((s) => s.ads.length) })).filter((n) => n.adsets.length)
  }, [campaignTree])
  const quietCount = adsIn(campaignTree) - adsIn(deliveringTree)
  const shownTree = deliveringOnly ? deliveringTree : campaignTree
  const streakMap = useMemo(() => { const m = new Map(); tree.forEach((n) => n.adsets.forEach((s) => s.ads.forEach((a) => m.set(a.ad.id, a.streak)))); return m }, [tree])
  const streaks = useMemo(() => ({ hot: (id) => streakMap.get(id)?.hot || 0, quiet: (id) => streakMap.get(id)?.quiet ?? null }), [streakMap])
  const openAdData = (number) => { try { window.__afAdsDataSeed = String(number).toUpperCase() } catch { /* */ } window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: 'adsdata' })) }

  const refetchAllSpend = async () => {
    setBusy('syncing'); setSaid('')
    try { await afApi.pullMeta({ full: true }); setTick((n) => n + 1) } catch (e) { setSaid(String(e.message || e)) }
    setBusy('')
  }

  const head = (sub) => (
    <header className="afn-head">
      <div>
        <h2>Performance</h2>
        {sub}
      </div>
      <div className="afn-tools afn-deskdate">
        <TimeRangePicker from={range.from} to={range.to} defaultPreset="max" storageKey="af-results-range" onChange={(a, b) => setRange({ from: a || '', to: b || '' })} />
      </div>
    </header>
  )
  if (err && !f) return <div className="afn">{head(null)}<p className="afn-err">{err}</p></div>
  if (!f) return <div className="afn">{head(null)}<Loader /></div>

  const { t, l1, l2, l12, docs } = f
  const nothingImported = !docs.leads.count && !docs.spend.count && !docs.conversions.count
  const panels = (
    <div className="afn-stack">
      <section className="afn-card">
        <h3 className="afn-h3">Leads — {docs.leads.source === 'crm' ? 'from the CRM' : docs.leads.source || 'not imported'}</h3>
        <p className="afn-muted">{docs.leads.count.toLocaleString('en-IN')} rows{docs.leads.source === 'crm' ? ', read straight from the CRM and refreshed on every sync — no sheet to import.' : '.'}</p>
      </section>
      <section className="afn-card">
        <h3 className="afn-h3">Spend — {docs.spend.source === 'meta' ? "from the admin's Meta sync" : docs.spend.source || 'not imported'}</h3>
        <p className="afn-muted">{docs.spend.count.toLocaleString('en-IN')} rows{docs.spend.source === 'meta' ? ' — Spend comes from the admin’s Meta sync now, so there is nothing to import here.' : '.'}</p>
      </section>
      <section className="afn-card">
        <h3 className="afn-h3">Programme sales — {docs.conversions.source === 'crm' ? 'from the CRM' : docs.conversions.source || 'not imported'}</h3>
        <p className="afn-muted">{docs.conversions.count.toLocaleString('en-IN')} rows{docs.conversions.source === 'crm' ? ', read straight from the CRM and refreshed on every sync — no sheet to import.' : '.'}</p>
      </section>
      {(f.unknownAds.length > 0 || f.ignored.length > 0) && (
        <section className="afn-card afn-stack">
          <h3 className="afn-h3">Unmatched ads</h3>
          {f.unknownAds.length > 0 && (
            <>
              <p className="afn-muted">{f.unknownAds.length} number{f.unknownAds.length === 1 ? '' : 's'} in your files with no row in this library. Their spend and opt-ins still count. Click one to ignore it for good — then it does not.</p>
              <div className="afn-chips">
                {f.unknownAds.slice(0, 30).map((k) => (
                  <button key={k} type="button" className="afn-chip" disabled={Boolean(busy)} title={`Ignore ${k} — its spend and opt-ins leave every figure`} onClick={() => edit((prev) => addIgnored(prev, k))}>{k} ×</button>
                ))}
              </div>
              {f.backfill.ads.length > 0 && <button type="button" className="afn-btn afn-btn--primary afn-btn--sm" onClick={() => setShowBackfill(true)}>Review {f.backfill.ads.length} to rebuild…</button>}
            </>
          )}
          {f.ignored.length > 0 && (
            <>
              <p className="afn-muted">Ignored — {f.ignored.length} kept out of every figure. Click to bring one back.</p>
              <div className="afn-chips">
                {f.ignored.map((k) => <button key={k} type="button" className="afn-chip" disabled={Boolean(busy)} title={`Stop ignoring ${k}`} onClick={() => edit((prev) => removeIgnored(prev, k))}>{k} ↩</button>)}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )

  if (nothingImported && !showImport) {
    return <div className="afn">{head(<p>Two files, one picture. The VSL sheet brings opt-ins, leads and revenue; the Ads Manager export brings spend and delivery. Both join to the register on the ad number, which is what turns them into CPL and ROAS per ad.</p>)}{panels}</div>
  }

  return (
    <div className="afn">
      {head(
        <>
          <p>{docs.leads.count} opt-ins <Freshness at={docs.leads.importedAt} /> · {docs.spend.count ? `${docs.spend.count} spend rows ` : 'no spend imported '}{docs.spend.count > 0 && <Freshness at={docs.spend.importedAt} />}{(docs.leads.sheetUrl || docs.spend.sheetUrl) && ` · auto-syncs every ${SYNC_MINUTES} min`}</p>
          {docs.spend.meta?.until && <MetaWindow meta={docs.spend.meta} />}
        </>,
      )}

      {/* Phone (2026-12-03): Date, Live only, With data and Test sets are in the Filter sheet
          (AfPhoneFilter) — applied only on Apply; Update stays here. */}
      <AfPhoneFilter
        topics={[
          { id: 'date', label: 'Date', kind: 'range', value: range, defaultValue: { from: '', to: '' }, allLabel: 'All dates' },
          { id: 'live', label: 'Live only', kind: 'radio', options: onOff, value: yes(liveOnly), defaultValue: 'off' },
          { id: 'data', label: 'With data', kind: 'radio', options: onOff, value: yes(deliveringOnly), defaultValue: 'off' },
          { id: 'test', label: 'Test sets', kind: 'radio', options: onOff, value: yes(testOnly), defaultValue: 'off' },
        ]}
        onApply={(d) => { setRange({ from: d.date?.from || '', to: d.date?.to || '' }); setLiveOnly(d.live === 'on'); setDeliveringOnly(d.data === 'on'); setTestOnly(d.test === 'on') }}
        active={Boolean(range.from || range.to || liveOnly || deliveringOnly || testOnly)}
        onClear={() => { setRange({ from: '', to: '' }); setLiveOnly(false); setDeliveringOnly(false); setTestOnly(false) }} />
      <div className="afn-tools">
        {hiddenCount > 0 && (
          <button type="button" className={cx('afn-btn afn-btn--sm afn-deskonly', liveOnly && 'is-on')} onClick={() => setLiveOnly((v) => !v)}
            title={liveOnly ? `Showing only campaigns with a live ad. ${hiddenCount} hidden — the totals above still count them.` : 'Hide campaigns with no ad currently set to Active'}>
            {liveOnly ? `Live only · ${hiddenCount} hidden` : 'Live only'}
          </button>
        )}
        {(quietCount > 0 || deliveringOnly) && (
          <button type="button" className={cx('afn-btn afn-btn--sm afn-deskonly', deliveringOnly && 'is-on')} onClick={() => setDeliveringOnly((v) => !v)}
            title={deliveringOnly ? `Showing only ads that spent or brought an opt-in in this range, switched on or not. ${quietCount} empty ${quietCount === 1 ? 'row' : 'rows'} hidden — none of them had any money in it.` : 'Hide rows with no spend and no opt-ins in this range'}>
            {deliveringOnly ? `With data · ${quietCount} hidden` : 'With data'}
          </button>
        )}
        {movedCount > 0 && (
          <button type="button" className={cx('afn-btn afn-btn--sm afn-deskonly', testOnly && 'is-on')} onClick={() => setTestOnly((v) => !v)}
            title={testOnly ? `Showing only the sets you test in. ${movedCount} Winner and Graveyard ad ${movedCount === 1 ? 'set' : 'sets'} hidden — the totals above still count them.` : 'Hide Winner and Graveyard ad sets — the ads already moved'}>
            {testOnly ? `Test sets · ${movedCount} hidden` : 'Test sets'}
          </button>
        )}
        <button type="button" className="afn-btn afn-btn--sm" onClick={() => setShowImport((v) => !v)}>{showImport ? 'Hide' : 'Update'}</button>
        {busy && <span className="afn-muted">{busy === 'syncing' ? 'Pulling…' : 'Saving…'}</span>}
        {said && <span className="afn-muted">{said}</span>}
      </div>

      {metaOn && docs.spend.count > 0 && docs.spend.source !== 'meta' && (
        <p className="afn-warn"><strong>Spend is coming from the sheet, not Meta.</strong> Meta is configured on the server but the last pull failed, so the sheet took over — you are seeing ad-set totals, not per-ad cost, and nothing newer than the sheet holds.</p>
      )}
      {metaOn && docs.spend.source === 'meta' && f.totalSpend === 0 && t.leads > 0 && (
        <p className="afn-warn">
          <strong>No spend in this range, but {t.leads} opt-ins arrived in it.</strong> A pull that comes back empty looks exactly like a range nobody spent anything in, and the two are not equally likely. CPL, ROAS and every cost figure below are blank because of it.{' '}
          <button type="button" className="afn-link" onClick={refetchAllSpend} disabled={busy === 'syncing'}>Re-read the full history from Meta</button>.
        </p>
      )}
      {f.spendLevel === 'adset' && (
        <p className="afn-note"><strong>Spend is per ad set</strong>, so cost, CPL and ROAS stop at the ad set — individual ads show a dash rather than a guessed share.{' '}<span title="Meta does not report how an ad set's spend split between its ads, so any per-ad figure would be invented. An Ads Manager export broken down by Ads carries the real numbers.">Why?</span></p>
      )}

      {showImport && panels}

      <div className="afn-tiles">
        <SumTile label="Spend" value={f.totalSpend ? fmt.format(f.totalSpend) : '—'} sub={f.totalSpend && t.leads ? `${fmt.format(f.totalSpend / t.leads)} per opt-in` : ''} />
        <div className="afn-tile">
          <span className="afn-tile__label">Leads <span className="afn-muted afn-small" title="Every opt-in (checkout started) — paid and free together">· <b>{t.leads}</b> opt-ins</span></span>
          <span className="afn-tile__value afn-tile__value--good">
            <span title={`${rate(t.paid, t.leads).toFixed(0)}% of opt-ins paid`}>{t.paid} <small className="afn-muted">{rate(t.paid, t.leads).toFixed(0)}%</small></span>{' '}
            <span className="afn-muted afn-small" title={`${t.created || 0} order created · ${t.failed || 0} payment failed (${rate(f.freeLeads, t.leads).toFixed(0)}% of opt-ins)`}>· <b>{f.freeLeads}</b> free {rate(f.freeLeads, t.leads).toFixed(0)}%</span>
          </span>
          {t.leads > 0 && (
            <span className="afn-bar">
              {t.paid > 0 && <i className="afn-bar--paid" style={{ flexGrow: t.paid }} title={`${t.paid} paid`} />}
              {t.created > 0 && <i className="afn-bar--created" style={{ flexGrow: t.created }} title={`${t.created} order created`} />}
              {t.failed > 0 && <i className="afn-bar--failed" style={{ flexGrow: t.failed }} title={`${t.failed} payment failed`} />}
            </span>
          )}
          {f.undated > 0 && <span className="afn-tile__sub">{f.undated} undated excluded</span>}
        </div>
        <SumTile label="CPL" value={f.totalSpend && t.paid ? fmt.format(f.totalSpend / t.paid) : '—'} title="Spend ÷ paid leads" sub={f.totalSpend && f.freeLeads ? `${fmt.format(f.totalSpend / f.freeLeads)} per free lead` : ''} />
        <SumTile label={`Tripwire ₹${f.frontPrice}`} value={fmt.format(t.revenue)} sub={`${t.paid} leads`} />
        <SumTile label="Programme L1" value={fmt.format(l1.hcRevenue)} tone="good" sub={<><SalesBadge n={l1.converted} />{l1.converted - l1.hcMissing > 0 && ` · avg ${fmt.format(l1.hcRevenue / (l1.converted - l1.hcMissing))}`}</>} />
        <SumTile label="Programme L2" value={fmt.format(f.legacyValue + l2.hcRevenue)} tone="good"
          sub={<><SalesBadge n={f.legacyCount + l2.converted} />{f.legacyCount + l2.converted - l2.hcMissing - f.legacyMissing > 0 && ` · avg ${fmt.format((f.legacyValue + l2.hcRevenue) / (f.legacyCount + l2.converted - l2.hcMissing - f.legacyMissing))}`}</>} />
        <SumTile label="Programme L1 & L2" value={fmt.format(l12.hcRevenue)} tone="good" sub={<><SalesBadge n={l12.converted} />{l12.converted - l12.hcMissing > 0 && ` · avg ${fmt.format(l12.hcRevenue / (l12.converted - l12.hcMissing))}`}</>} />
        <SumTile label="Programme All" value={fmt.format(f.allProgrammeValue)} tone="good" sub={<><SalesBadge n={f.legacyCount + l1.converted + l2.converted + l12.converted} /> · L1 + L2 + L1 &amp; L2</>} />
        <SumTile label="ROAS" value={f.netSpend > 0 ? (f.allProgrammeValue / f.netSpend).toFixed(2) : '—'}
          tone={f.netSpend > 0 ? (f.allProgrammeValue / f.netSpend >= ROAS_OK ? 'good' : 'bad') : null}
          title={f.netSpend > 0 ? `${fmt.format(f.allProgrammeValue)} programme ÷ (${fmt.format(f.totalSpend)} spend − ${fmt.format(t.revenue)} tripwire)` : undefined}
          sub={f.netSpend > 0 ? `on ${fmt.format(f.netSpend)} net spend` : 'import spend to see this'} />
      </div>

      {f.byKind.list.length > 0 && (
        <p className="afn-camefrom">
          <span className="afn-label">Leads came from</span>
          {f.byKind.list.map((k) => (
            <span key={k.kind} title={`${k.paid} paid of ${k.leads} opt-ins${k.converted ? `, ${k.converted} programme sale${k.converted === 1 ? '' : 's'}` : ''}`}>
              <b>{k.kind}</b> {k.paid} <span className="afn-muted">of {k.leads}</span>{k.converted > 0 && <span className="afn-good"> {k.converted} sold</span>}
            </span>
          ))}
          {f.byKind.untraced.leads > 0 && <span title="These opt-ins carried no ad number, so no creative can be credited"><b>no ad</b> {f.byKind.untraced.paid} <span className="afn-muted">of {f.byKind.untraced.leads}</span></span>}
        </p>
      )}
      {hiddenSpend > 0 && <p className="afn-note">{fmt.format(hiddenSpend)} of this is in {hiddenCount} campaign{hiddenCount === 1 ? '' : 's'} hidden by <strong>Live only</strong> — switched off now, but they spent it in this range. Turn the filter off to see them.</p>}
      {f.setAside.keys.length > 0 && (
        <p className="afn-note">Set aside: {fmt.format(f.setAside.spend)}{f.setAside.leads > 0 && ` and ${f.setAside.leads} opt-in${f.setAside.leads === 1 ? '' : 's'}`} from {f.setAside.keys.length} ignored ad{f.setAside.keys.length === 1 ? '' : 's'} ({f.setAside.keys.join(', ')}) — not in any figure above. Restore them under Update.</p>
      )}

      {f.conv.unattributed > 0 && (
        <section className="afn-card afn-flush">
          <h3 className="afn-h3 afn-pad">{f.conv.unattributed} sale{f.conv.unattributed === 1 ? '' : 's'} with no traceable ad · {fmt.format(f.untracedValue)}</h3>
          <p className="afn-muted afn-pad">Paid, but the phone does not appear in the opt-ins — so no ad can be credited. Counted as sales in Programme, at ₹0 because the payments feed carries no Paid amount; left out of every per-ad row below rather than spread across the ads as a guess.{f.conv.disagrees > 0 && ` The sheet's own IN LEADS column disagrees on ${f.conv.disagrees} of them.`}</p>
          <div className="afn-scroll">
            <table className="adm-table afn-table">
              <thead><tr><th>Paid</th><th>Name</th><th>Coach</th><th>Setter</th><th>Source</th></tr></thead>
              <tbody>{f.conv.list.map((c) => <tr key={c.person}><td>{c.iso || '—'}</td><td>{c.name || '—'}</td><td>{c.coach || '—'}</td><td>{c.setter || '—'}</td><td>{c.source || '—'}</td></tr>)}</tbody>
            </table>
          </div>
          {f.conv.total > 40 && <p className="afn-muted afn-pad">Showing the 40 most recent of {f.conv.total}.</p>}
        </section>
      )}

      <section className="afn-card afn-flush">
        <div className="afn-scroll">
          <table className="adm-table afn-table">
            <thead>
              <tr>
                <th>
                  Campaign ▸ ad set ▸ ad{' '}
                  <button type="button" className="afn-link afn-small" title="Fold every ad set, so each shows as one row" onClick={() => setCollapsed((c) => { const next = { ...c }; shownTree.forEach((node) => { next[node.campaign.id] = false; node.adsets.forEach((s) => { next[`set:${s.adset.id}`] = true }) }); return next })}>Fold all ad sets</button>{' · '}
                  <button type="button" className="afn-link afn-small" title="Unfold every campaign and ad set, so every ad shows" onClick={() => setCollapsed({})}>Unfold all</button>
                </th>
                <th title="The day the ad was made — from Meta where it has said, otherwise the day its number was issued here">Made</th>
                <th>Status</th>
                <th className="afn-num">Spend</th>
                <th className="afn-num" title="Every checkout started — created, failed and paid together">Opt-in</th>
                <th className="afn-num" title="order_created — reached checkout, never got to payment">Created</th>
                {f.anyFailed && <th className="afn-num" title="payment_failed — tried to pay and the payment was refused">Failed</th>}
                <th className="afn-num" title="Leads — opt-ins whose ₹199 payment arrived">Leads</th>
                <th className="afn-num" title="Spend divided by leads — what one lead cost">CPL</th>
                <th className="afn-num">Conv</th>
                <th className="afn-num" title="Programme revenue: the Paid amounts coaches recorded on the sales (₹199 checkouts not included)">Value</th>
                <th className="afn-num">ROAS</th>
                <th title="Out of a hundred — each ad, ad set or campaign against the rest of the account: 30% lead efficiency and 35% sales per lead, 10% for selling on separate days and 25% for volume and reliability. Leads and money over the last 7 days, sales over 14. The same score on every page; it does not move with the dates picked above. Sixty-six is average. A badge is filled only with 12+ opt-ins and a 30%+ lead rate over its whole life; miss either and it is outlined.">Score</th>
              </tr>
            </thead>
            <tbody>
              {shownTree.map((node) => {
                const shut = collapsed[node.campaign.id]
                return (
                  <React.Fragment key={node.campaign.id}>
                    <tr className="afn-camprow">
                      <td colSpan={3}>
                        <button type="button" className="afn-setname" onClick={() => setCollapsed((c) => ({ ...c, [node.campaign.id]: !shut }))}>
                          <span className={cx('afn-caret', !shut && 'is-open')}>›</span> <span className="afn-mono">{node.campaign.number}</span> {node.campaign.name}
                        </button>
                      </td>
                      <StatCells leads={node.leads} spend={node.spend} fmt={fmt} showFailed={f.anyFailed} verdict={node.verdict} />
                    </tr>
                    {!shut && node.adsets.map((s) => {
                      const setShut = collapsed[`set:${s.adset.id}`]
                      return (
                        <React.Fragment key={s.adset.id}>
                          <tr className="afn-setrow">
                            <td colSpan={3}>
                              <button type="button" className="afn-setname afn-indent" aria-expanded={!setShut} onClick={() => setCollapsed((c) => ({ ...c, [`set:${s.adset.id}`]: !setShut }))}>
                                <span className={cx('afn-caret', !setShut && 'is-open')}>›</span> <span className="afn-mono">{s.adset.number}</span> {s.adset.name}
                                {setShut && <FoldedCount shown={s.ads.length} counts={s.counts} />}
                              </button>
                            </td>
                            <StatCells leads={s.leads} spend={s.spend} fmt={fmt} showFailed={f.anyFailed} verdict={s.verdict} />
                          </tr>
                          {!setShut && s.ads.map((a) => (
                            <tr key={a.ad.id} className={cx('afn-adrow', a.ad.status === 'Active' && 'is-live', !a.spend?.spend && !a.leads?.leads && 'is-empty')} onClick={() => (onOpenAd ? onOpenAd(a.ad) : openAdData(a.ad.number))}>
                              <td className="afn-name afn-indent2">
                                {metaOn && <button type="button" className="afn-play" title={`Watch ${a.ad.number} as it runs`} onClick={(e) => { e.stopPropagation(); setPreviewAd(a.ad) }}>▶</button>}
                                <CodeRail name={a.ad.adName} size="sm" />
                                <AdStreak ad={a.ad} streaks={streaks} />
                                <PageSplit ad={a.ad} split={splitByCode(f.splits, a.ad.splitCode)} counts={f.pageLeads} />
                              </td>
                              <td className={cx('afn-num', !a.created && 'afn-nil')}>{madeOn(a.created)}</td>
                              <td><StatusChip status={a.ad.status} /></td>
                              <StatCells leads={a.leads} spend={a.spend} fmt={fmt} showFailed={f.anyFailed} verdict={a.verdict} />
                            </tr>
                          ))}
                        </React.Fragment>
                      )
                    })}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
        {!tree.length && <p className="afn-muted afn-pad">No ads logged yet, so there is nothing to join these numbers to.</p>}
      </section>

      <Messaging m={f.messaging} fmt={fmt} days={countDays(range.from, range.to) || null} onOpenAd={(n) => (onOpenAd ? onOpenAd(f.adsByNumber[String(n).toUpperCase()]) : openAdData(n))} />

      <GenderSplit split={f.gender} overrides={f.nameGenders}
        onSet={(given, gender) => edit((prev) => { const next = { ...(prev.nameGenders || {}) }; if (gender) next[given] = gender; else delete next[given]; return { ...prev, nameGenders: next } })} />

      <section className="afn-card">
        <LeadList rows={f.optIns} data={{ ads: Object.values(f.adsByNumber), adsets: f.adsets }} fmt={fmt} />
      </section>

      {previewAd && <AdPreview ad={previewAd} onClose={() => setPreviewAd(null)} />}

      {showBackfill && (
        <Modal title="Rebuild from the leads sheet" onClose={() => setShowBackfill(false)} wide
          foot={(
            <>
              <span className="afn-muted afn-small">Names are taken verbatim from the sheet, so they reconcile with your UTM data.</span>
              <div className="afn-actions">
                <button type="button" className="afn-btn" onClick={() => setShowBackfill(false)}>Cancel</button>
                <button type="button" className="afn-btn afn-btn--primary" onClick={() => { const plan = f.backfill; setShowBackfill(false); edit((prev) => applyBackfill(prev, plan), 'Added to the register.') }}>Add all to the register</button>
              </div>
            </>
          )}>
          <div className="afn-stack">
            <p className="afn-muted">Every opt-in carries the campaign, ad set and ad it came from, which is enough to rebuild the rows that were never logged. Ads come in <strong>Inactive</strong> — they exist in Meta, but nothing here knows whether they still deliver. An Ads Manager export corrects them all at once.</p>
            {f.backfill.campaigns.length > 0 && <div><h3 className="afn-h3">Campaigns · {f.backfill.campaigns.length}</h3>{f.backfill.campaigns.map((c) => <div key={c.name} className="afn-backup"><span className="afn-mono">{c.number}</span><span>{c.name}</span><span className="afn-muted">{c.leads} opt-ins</span></div>)}</div>}
            {f.backfill.adsets.length > 0 && <div><h3 className="afn-h3">Ad sets · {f.backfill.adsets.length}</h3>{f.backfill.adsets.map((a) => <div key={a.name} className="afn-backup"><span className="afn-mono">{a.number}</span><span>{a.name}</span><span className="afn-muted">{a.leads} opt-ins</span></div>)}</div>}
            <div><h3 className="afn-h3">Ads · {f.backfill.ads.length}</h3>{f.backfill.ads.map((a) => <div key={a.number} className="afn-backup"><CodeRail name={a.adName} size="sm" /><span className="afn-muted" style={{ marginLeft: 'auto' }}>{a.leads} opt-ins</span></div>)}</div>
            {f.backfill.skipped.length > 0 && <p className="afn-warn">{f.backfill.skipped.length} could not be placed — {f.backfill.skipped.map((s) => `${s.adNumber} (${s.reason})`).join('; ')}</p>}
          </div>
        </Modal>
      )}
    </div>
  )
}
