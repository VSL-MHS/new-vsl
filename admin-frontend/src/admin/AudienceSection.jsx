/* ==========================================================================
   ANALYTICS → WHO THE LEADS ARE

   useAudience()   loads GET /analytics-audience once for the page's filters and
                   owns the "people in this group" list (the Leads modal).
   LeadSnapshot    under the funnel: where the people are now (one status each,
                   the furthest they got) and how fast the team reaches them.
   AudienceSection below the funnel: one card per detail — age, gender, sugar
                   level, profession, location (from the setters' calls), opt-in
                   time, day of week and funnel. Each group is a bar split into
                   leads (paid) and free leads, with how many converted; the group
                   that converts best is called out. Click a group for its people.

   Same people as the page's opt-ins (ad-acquired, registered in the range, the
   page's funnel), each counted once.

   2026-11-16: brought over from the old copy for its exact design (the user's
   call). The data comes from this app's own GET /marketing-audience — one row
   per opt-in, counted by the app's unified rules (booked = a setter's completed
   booking call, call speed over paid leads, opt-in times from 5 am) — and is
   grouped here into the shape the old cards read.
   ========================================================================== */
import { useEffect, useMemo, useRef, useState } from 'react'
import { adminApi } from './adminApi.js'
import { classifyLocation, LeadsModal } from './Admin.jsx'
import './AudienceSection.css'

const NUM = (v) => (v == null ? '—' : Number(v).toLocaleString('en-IN'))
const INR = (v) => (v == null ? '—' : `₹${Math.round(Number(v)).toLocaleString('en-IN')}`)
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null)
// Bar colours: one tone per group, the Sales Board's Audience insights palette
// (the user's call, 2026-11-22 — colours/look only; content unchanged). The solid
// part is leads, the light part of the same tone is free leads.
const TONES = ['#8b5cf6', '#3b82f6', '#22a35a', '#f5a524', '#e5484d', '#2aa3b8', '#7c3aed', '#db2777', '#4f46e5']
const MIN_RATE = 5 // a group's conversion rate only counts as "converts best" from this many opt-ins up

// ---- grouping raw values (setters pick from fixed pills; older and imported rows hold raw numbers) ----
const AGE_ORDER = ['Under 18', '18–24', '25–34', '35–44', '45–54', '55+']
const AGE_PILL = { '<18': 'Under 18', '18-24': '18–24', '25-34': '25–34', '35-44': '35–44', '45-54': '45–54', above: '55+' }
const SUGAR_ORDER = ['Under 160', '160–200', '200–250', '250–300', '300+', 'No sugar']
const SUGAR_PILL = { '<160': 'Under 160', '160-200': '160–200', '200-250': '200–250', '250-300': '250–300', '300 above': '300+', 'no sugar': 'No sugar' }
const PROFESSIONS = ['Private', 'Govt', 'Daily wages', 'Retired', 'House wife', 'Business', 'Others']
const BANDS = [
  { label: 'Morning', hint: '5 am – 12 pm', from: 5, to: 12 },
  { label: 'Afternoon', hint: '12 pm – 5 pm', from: 12, to: 17 },
  { label: 'Evening', hint: '5 pm – 9 pm', from: 17, to: 21 },
  { label: 'Night', hint: '9 pm – 5 am', from: 21, to: 29 },
]
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const numOf = (s) => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : null)
const tidy = (s) => String(s).trim().replace(/\b\w/g, (c) => c.toUpperCase())

function ageGroup(raw) {
  const s = String(raw).trim().toLowerCase()
  if (AGE_PILL[s]) return AGE_PILL[s]
  const n = numOf(s)
  if (n != null && n > 0 && n < 120) return n < 18 ? 'Under 18' : n < 25 ? '18–24' : n < 35 ? '25–34' : n < 45 ? '35–44' : n < 55 ? '45–54' : '55+'
  return tidy(raw)
}
function sugarGroup(raw) {
  const s = String(raw).trim().toLowerCase()
  if (SUGAR_PILL[s]) return SUGAR_PILL[s]
  const n = numOf(s)
  if (n != null && n > 0) return n < 160 ? 'Under 160' : n < 200 ? '160–200' : n < 250 ? '200–250' : n < 300 ? '250–300' : '300+'
  return tidy(raw)
}
function genderGroup(raw) {
  const s = String(raw).trim().toLowerCase()
  return s === 'male' || s === 'm' ? 'Male' : s === 'female' || s === 'f' ? 'Female' : 'Others'
}
function professionGroup(raw) {
  const s = String(raw).trim().toLowerCase()
  return PROFESSIONS.find((p) => p.toLowerCase() === s) || tidy(raw)
}
const bandGroup = (raw) => {
  const h = Number(raw); const hh = h < 5 ? h + 24 : h
  return (BANDS.find((b) => hh >= b.from && hh < b.to) || BANDS[3]).label
}
const dayGroup = (raw) => DAYS[Number(raw) - 1] || String(raw)
// Chennai (with its areas) or one of the Tamil Nadu districts; anything else (outside Tamil Nadu,
// or a spelling the list doesn't know) is one catch-all group.
const OTHER_PLACES = 'Other places'
const locationGroup = (raw) => { const d = classifyLocation(raw).district; return d === 'Others' ? OTHER_PLACES : d }
// Catch-all groups are listed but never named as the group that "converts best".
const CATCH_ALL = new Set([OTHER_PLACES, 'Others'])

const Ico = ({ d }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const ICONS = {
  age: <><path d="M12 3v3" /><rect x="4" y="9" width="16" height="11" rx="2" /><path d="M4 14c2.7 1.6 5.3 1.6 8 0s5.3-1.6 8 0" /></>,
  gender: <><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9" r="2.4" /><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5" /></>,
  sugar: <path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11z" />,
  profession: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /><path d="M3 13h18" /></>,
  location: <><path d="M12 21s-7-6.3-7-11.5a7 7 0 0 1 14 0C19 14.7 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></>,
  hour: <><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></>,
  day: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  funnel: <path d="M3 4h18l-7 8.5V19l-4 2v-8.5z" />,
}

// The details, in card order. `fromCall`: recorded by the setters, so it can be missing.
function topicsFor(funnelLabels) {
  return [
    { key: 'age', title: 'Age', group: ageGroup, order: AGE_ORDER, fromCall: true },
    { key: 'gender', title: 'Gender', group: genderGroup, order: ['Male', 'Female', 'Others'], fromCall: true },
    { key: 'sugar', title: 'Sugar level', group: sugarGroup, order: SUGAR_ORDER, fromCall: true },
    { key: 'profession', title: 'Profession', group: professionGroup, order: PROFESSIONS, fromCall: true },
    { key: 'location', title: 'Location', group: locationGroup, order: null, top: 8, wide: true, fromCall: true },
    { key: 'hour', title: 'Opt-in time', group: bandGroup, order: BANDS.map((b) => b.label), hints: Object.fromEntries(BANDS.map((b) => [b.label, b.hint])) },
    { key: 'day', title: 'Day of week', group: dayGroup, order: DAYS },
    // ('free' is a funnel here, not free leads — named so the two don't read alike)
    { key: 'funnel', title: 'Funnel', group: (raw) => funnelLabels?.[raw] || (raw === 'free' ? 'Free funnel' : tidy(raw)), order: null },
  ]
}

// ---- totals ----
// A server row: [ad, value, opt-ins, leads, appointments, consultations, converted, revenue]
const blank = () => ({ o: 0, l: 0, a: 0, c: 0, x: 0, r: 0 })
const addRow = (t, r) => { t.o += r[2]; t.l += r[3]; t.a += r[4]; t.c += r[5]; t.x += r[6]; t.r += r[7] }
const rankIn = (order, label) => { const i = order.indexOf(label); return i < 0 ? order.length : i }

// One topic's rows → its groups (each with its raw values and per-ad totals), the "not recorded" share and the total.
function summarise(rows, topic) {
  const segs = new Map(); const none = { ...blank(), ads: new Map() }; const total = blank()
  for (const r of rows || []) {
    addRow(total, r)
    const ad = r[0] || ''
    let seg = none
    if (r[1] != null) {
      const label = topic.group(r[1])
      if (!segs.has(label)) segs.set(label, { label, ...blank(), ads: new Map(), values: new Set() })
      seg = segs.get(label)
      seg.values.add(r[1])
    }
    addRow(seg, r)
    if (!seg.ads.has(ad)) seg.ads.set(ad, blank())
    addRow(seg.ads.get(ad), r)
  }
  const list = [...segs.values()]
  if (topic.order) list.sort((p, q) => rankIn(topic.order, p.label) - rankIn(topic.order, q.label) || q.o - p.o)
  else list.sort((p, q) => CATCH_ALL.has(p.label) - CATCH_ALL.has(q.label) || q.o - p.o || p.label.localeCompare(q.label))
  return { segs: list, none, total }
}

// The group that converts best: highest conversion rate among groups with enough opt-ins to judge.
function bestSeg(segs) {
  let best = null
  for (const s of segs) {
    if (s.o < MIN_RATE || !s.x || CATCH_ALL.has(s.label)) continue
    if (!best || s.x / s.o > best.x / best.o || (s.x / s.o === best.x / best.o && s.x > best.x)) best = s
  }
  return best
}
// The ad that does most for a group: most conversions, then most leads, then most opt-ins.
function topAd(ads) {
  let best = null
  for (const [ad, t] of ads) {
    if (!ad) continue
    if (!best || t.x > best.t.x || (t.x === best.t.x && (t.l > best.t.l || (t.l === best.t.l && t.o > best.t.o)))) best = { ad, t }
  }
  return best
}
const adTag = (code) => `AD${String(code).padStart(3, '0')}`

// ---- data + the people list ----
// One compact row per opt-in from GET /marketing-audience:
// [phone, name, registered_at, paid, converted, funnelKey, status, age, gender,
//  sugar, profession, location, adNo, booked, consulted, amount, offline, regFee]
const R = { phone: 0, name: 1, reg: 2, paid: 3, conv: 4, fk: 5, st: 6, age: 7, gender: 8, sugar: 9, profession: 10, location: 11, ad: 12, booked: 13, consulted: 14, amount: 15, offline: 16, fee: 17 }
// Server status key → card key. The 13 states (leadNowStatusSql, the user's list
// 2026-11-24) use their own names; the old 7-state names still map, so an older
// server (or the demo fixture) keeps drawing.
const ST_KEY = {
  refunded: 'refunded', converted: 'converted', approval: 'approval', coachfu: 'coachfu', notconv: 'notconv',
  noshow: 'noshow', cancelled: 'cancelled', booked: 'booked', callback: 'callback', notbooked: 'notbooked',
  notpick: 'notpick', incomplete: 'incomplete', notcalled: 'notcalled',
  talked: 'incomplete', notint: 'notbooked',
}
const istOf = (iso) => { const d = new Date(new Date(iso).getTime() + 330 * 60000); return { h: d.getUTCHours(), dow: d.getUTCDay() } }
const blankVal = (v) => (v == null || String(v).trim() === '' ? null : v)
// The raw value each topic groups by, for one person.
const VALUE_OF = {
  age: (r) => blankVal(r[R.age]), gender: (r) => blankVal(r[R.gender]), sugar: (r) => blankVal(r[R.sugar]),
  profession: (r) => blankVal(r[R.profession]), location: (r) => blankVal(r[R.location]),
  hour: (r) => istOf(r[R.reg]).h, day: (r) => ((istOf(r[R.reg]).dow + 6) % 7) + 1, funnel: (r) => r[R.fk],
}
// The old cards' shape: per topic, rows of [ad, value, opt-ins, leads, appointments, consultations, converted, revenue].
function shape(d) {
  const people = d?.rows || []
  const rows = Object.fromEntries(Object.keys(VALUE_OF).map((k) => [k, people.map((r) => [
    r[R.ad] ?? '', VALUE_OF[k](r), 1, r[R.paid] ? 1 : 0, r[R.booked] ? 1 : 0, r[R.consulted] ? 1 : 0, r[R.conv] ? 1 : 0, r[R.conv] ? (r[R.amount] || 0) : 0,
  ])]))
  const status = {}
  for (const r of people) { const k = ST_KEY[r[R.st]] || 'notcalled'; status[k] = (status[k] || 0) + 1 }
  const sp = d?.speed || {}
  return {
    people, rows,
    snapshot: {
      people: people.length, status,
      calledAfter: sp.paid || 0, withinHour: sp.calledIn1h || 0,
      medianMinutes: sp.firstCallSecs == null ? null : Math.round(sp.firstCallSecs / 60),
      medianConvDays: sp.daysToConvert == null ? null : Math.round(sp.daysToConvert),
      avgSale: sp.avgSale ?? null, repeats: sp.repeat ?? 0,
    },
  }
}
// Who is in a group: the same topic value(s), or (none) the ones with nothing recorded, or a status.
function peopleFor(data, q) {
  const list = (data?.people || []).filter((r) => {
    if (q.list === 'status') return q.values.includes(ST_KEY[r[R.st]] || 'notcalled')
    const v = VALUE_OF[q.list]?.(r)
    return q.none ? v == null : v != null && q.values.some((x) => String(x) === String(v))
  })
  return list.map((r) => ({ phone: r[R.phone], name: r[R.name], paid: !!r[R.paid], converted: !!r[R.conv], offline_paid: !!r[R.offline] && !r[R.paid], reg_fee: r[R.fee] || 0 }))
}

export function useAudience(filters) {
  const { funnel, from, to, pay = '' } = filters   // pay: Analytics' All / Paid / Free switch
  const [data, setData] = useState(null) // null = loading, false = failed
  const [people, setPeople] = useState(null) // { title, subtitle, list, values, none }
  useEffect(() => {
    let live = true
    setData(null)
    adminApi.marketingAudience({ funnel, from, to, pay })
      .then((d) => { if (live) setData(shape(d)) }).catch(() => { if (live) setData(false) })
    return () => { live = false }
  }, [funnel, from, to, pay])
  const open = (title, subtitle, q) => setPeople({ title, subtitle, ...q, at: Date.now() })
  const modal = people ? (
    <LeadsModal key={people.at} title={people.title} subtitle={people.subtitle}
      fetchLeads={() => peopleFor(data, people)}
      onClose={() => setPeople(null)} />
  ) : null
  return { data, open, modal }
}

// ---- 1. the snapshot under the funnel ----
const STATUSES = [
  { key: 'refunded', label: 'Refunded', hint: 'Converted, then the refund was approved' },
  { key: 'converted', label: 'Converted', hint: 'Converted in these dates (by payment date), whenever they registered' },
  { key: 'approval', label: 'Waiting for approval', hint: 'Coach marked Paid; an admin has not approved it yet' },
  { key: 'coachfu', label: 'Coach follow-up', hint: 'The 1:1 happened; the coach is following up (or has not saved a result yet)' },
  { key: 'notconv', label: 'Not converted', hint: 'The 1:1 happened; the coach marked Not paid' },
  { key: 'noshow', label: 'Not showed up', hint: 'Booked, and the coach marked them as not showed up' },
  { key: 'cancelled', label: 'Cancelled', hint: 'Booked, then the 1:1 was cancelled' },
  { key: 'booked', label: 'Booked — waiting for 1:1', hint: 'A setter booked the 1:1; it has not happened yet' },
  { key: 'callback', label: 'Call back', hint: 'The setter’s last call ended with a call back' },
  { key: 'notbooked', label: 'Not booked', hint: 'The setter’s last call ended Not Booked' },
  { key: 'notpick', label: 'Not picking', hint: 'The setter’s last call was not picked' },
  { key: 'incomplete', label: 'Incomplete call', hint: 'Called, but the call was incomplete or no result was saved' },
  { key: 'notcalled', label: 'Not called yet', hint: 'No call or call note yet' },
]
function duration(min) {
  if (min == null) return '—'
  if (min < 60) return `${min}m`
  if (min < 48 * 60) { const h = Math.floor(min / 60); const m = min % 60; return m ? `${h}h ${m}m` : `${h}h` }
  return `${Math.round(min / 1440)} days`
}

export function LeadSnapshot({ data, open }) {
  const sn = data?.snapshot
  const total = sn ? sn.people : 0
  const parts = sn ? STATUSES.map((s) => ({ ...s, n: Number(sn.status?.[s.key]) || 0 })) : []
  const openStatus = (s) => open(s.label, `${NUM(s.n)} people · where the leads are now`, { list: 'status', values: [s.key] })
  const stats = sn ? [
    { label: 'Called in 1 hr', value: sn.calledAfter ? `${pct(sn.withinHour, sn.calledAfter)}%` : '—', sub: `${NUM(sn.withinHour)} of ${NUM(sn.calledAfter)} called` },
    { label: 'First call', value: duration(sn.medianMinutes), sub: 'Typical time from opt-in to the first call: half are called sooner' },
    { label: 'Days to convert', value: sn.medianConvDays == null ? '—' : `${sn.medianConvDays} day${sn.medianConvDays === 1 ? '' : 's'}`, sub: 'Typical days from opt-in to joining the programme' },
    { label: 'Avg sale', value: INR(sn.avgSale), sub: 'Average amount collected per conversion' },
    { label: 'Repeat opt-ins', value: NUM(sn.repeats), sub: 'People who opted in more than once' },
  ] : []
  return (
    <section className="ma-card maud-snap" aria-label="Where the leads are now">
      <header className="maud-snap-head">
        <h3>Where the leads are now</h3>
        {sn && <span>{NUM(total)} people</span>}
      </header>
      {data === null && <p className="maud-empty maud-empty--sm">Loading…</p>}
      {data === false && <p className="maud-empty maud-empty--sm maud-empty--err">Couldn’t load this. Try again.</p>}
      {sn && (
        <>
          <div className="maud-snap-body">
            <div className="maud-snap-status">
              <div className="maud-stbar" role="list">
                {parts.filter((p) => p.n > 0).map((p) => (
                  <button key={p.key} type="button" role="listitem" className={`maud-stseg maud-st--${p.key}`}
                    style={{ flexGrow: p.n }} onClick={() => openStatus(p)}
                    title={`${p.label}: ${NUM(p.n)} (${pct(p.n, total)}%) · ${p.hint}`}
                    aria-label={`${p.label}: ${p.n} people, ${pct(p.n, total)}%. Show them.`} />
                ))}
              </div>
              <ul className="maud-stlegend">
                {parts.map((p) => (
                  <li key={p.key}>
                    <button type="button" disabled={!p.n} onClick={() => openStatus(p)} title={`${p.hint} · ${pct(p.n, total) ?? 0}% of the people`}>
                      <i className={`maud-stkey maud-st--${p.key}`} aria-hidden="true" />
                      <span>{p.label}</span>
                      <b>{NUM(p.n)}</b>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <dl className="maud-ministats">
              {stats.map((s) => (
                <div key={s.label} title={s.sub}>
                  <dt>{s.label}</dt>
                  <dd>{s.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </>
      )}
    </section>
  )
}

// ---- 2. the cards ----
function SegTip({ s, hint, up }) {
  const top = topAd(s.ads)
  return (
    <div className={`maud-tip ${up ? 'is-up' : ''}`} role="tooltip">
      <b className="maud-tip-title">{s.label}{hint && <span> · {hint}</span>}</b>
      <dl>
        <dt>Opt-ins</dt><dd>{NUM(s.o)}</dd>
        <dt>Leads</dt><dd>{NUM(s.l)} <em>{pct(s.l, s.o) ?? 0}%</em></dd>
        <dt>Free leads</dt><dd>{NUM(s.o - s.l)}</dd>
        <dt>Appointments</dt><dd>{NUM(s.a)}</dd>
        <dt>Consultations</dt><dd>{NUM(s.c)}</dd>
        <dt>Converted</dt><dd>{NUM(s.x)} <em>{pct(s.x, s.o) ?? 0}%</em></dd>
        {s.r > 0 && <><dt>Revenue</dt><dd>{INR(s.r)}</dd></>}
      </dl>
      {top && <p className="maud-tip-ad">Top ad: <b>{adTag(top.ad)}</b> · {NUM(top.t.o)} opt-ins, {NUM(top.t.x)} converted</p>}
      <p className="maud-tip-cta">Click to see these people</p>
    </div>
  )
}

function AudCard({ topic, sum, open }) {
  // Hover card for one group: { label, up }. Shown after a short pause on the row
  // (so rows the pointer only passes over while scrolling don't flash it), hidden
  // the moment the page scrolls, and opened ABOVE the row when there is no room
  // below it (the scroll glitch the user saw, 2026-11-22).
  const [hover, setHoverState] = useState(null)
  const timer = useRef(0)
  const setHover = (label, el) => {
    clearTimeout(timer.current)
    if (!label) { setHoverState(null); return }
    const show = () => {
      const r = el ? el.getBoundingClientRect() : null
      setHoverState({ label, up: !!r && window.innerHeight - r.bottom < 300 && r.top > 300 })
    }
    if (el) timer.current = setTimeout(show, 180)
    else show()
  }
  useEffect(() => {
    const hide = () => { clearTimeout(timer.current); setHoverState(null) }
    window.addEventListener('scroll', hide, { passive: true, capture: true })
    window.addEventListener('wheel', hide, { passive: true })
    return () => { clearTimeout(timer.current); window.removeEventListener('scroll', hide, { capture: true }); window.removeEventListener('wheel', hide) }
  }, [])
  const [all, setAll] = useState(false)
  const recorded = sum.total.o - sum.none.o
  const max = Math.max(1, ...sum.segs.map((s) => s.o))
  const best = bestSeg(sum.segs)
  const shown = topic.top && !all ? sum.segs.slice(0, topic.top) : sum.segs
  const hidden = sum.segs.length - shown.length
  const two = topic.wide && shown.length > 1
  const openSeg = (s) => open(`${topic.title} · ${s.label}`, `${NUM(s.o)} people`, { list: topic.key, values: [...s.values] })
  return (
    <article className={`maud-card ${topic.wide ? 'maud-card--wide' : ''}`}>
      <header className="maud-card-head">
        <span className="maud-ico"><Ico d={ICONS[topic.key]} /></span>
        <h3>{topic.title}</h3>
        <span className="maud-card-n" title={topic.fromCall ? 'People with this detail recorded on a call' : 'Everyone in the range'}>
          {NUM(topic.fromCall ? recorded : sum.total.o)} {topic.fromCall ? 'recorded' : 'people'}
        </span>
      </header>
      <p className={`maud-best ${best ? '' : 'is-none'}`}>
        {best
          ? <><b>{best.label}</b> converts best · {pct(best.x, best.o)}% <span>({NUM(best.x)} of {NUM(best.o)})</span></>
          : recorded ? `No group with ${MIN_RATE}+ opt-ins has converted yet` : 'Nothing recorded for this range yet'}
      </p>
      {shown.length > 0 && (
        <>
          <div className={`maud-colheads ${two ? 'maud-colheads--two' : ''}`} aria-hidden="true">
            {(two ? [0, 1] : [0]).map((i) => (
              <div key={i} className="maud-colhead"><span /><span /><span>Opt-ins</span><span>Converted</span></div>
            ))}
          </div>
          {/* the wide card reads down the first column, then the second */}
          <ul className={`maud-rows ${topic.wide ? 'maud-rows--two' : ''}`}
            style={topic.wide ? { gridTemplateRows: `repeat(${Math.ceil(shown.length / 2)}, auto)` } : undefined}>
            {shown.map((s, i) => (
              <li key={s.label} className="maud-li" style={{ '--t': TONES[i % TONES.length] }} onMouseLeave={() => setHover(null)}>
                <button type="button" className={`maud-row ${best && best.label === s.label ? 'is-best' : ''}`}
                  onMouseEnter={(e) => setHover(s.label, e.currentTarget)} onFocus={(e) => setHover(s.label, e.currentTarget)} onBlur={() => setHover(null)}
                  onClick={() => openSeg(s)}
                  aria-label={`${topic.title} ${s.label}: ${s.o} opt-ins, ${s.l} leads, ${s.o - s.l} free leads, ${s.x} converted. Show these people.`}>
                  <span className="maud-lab">{s.label}</span>
                  <span className="maud-track">
                    <span className="maud-fill" style={{ width: `${Math.max(3, (s.o / max) * 100)}%` }}>
                      {s.l > 0 && <i className="maud-seg maud-seg--lead" style={{ flexGrow: s.l }} />}
                      {s.o - s.l > 0 && <i className="maud-seg maud-seg--free" style={{ flexGrow: s.o - s.l }} />}
                    </span>
                  </span>
                  <span className="maud-num">{NUM(s.o)}</span>
                  <span className={`maud-conv ${s.x ? '' : 'is-zero'}`}>{s.x ? <><b>{NUM(s.x)}</b> · {pct(s.x, s.o)}%</> : '0'}</span>
                </button>
                {hover?.label === s.label && <SegTip s={s} hint={topic.hints?.[s.label]} up={hover.up} />}
              </li>
            ))}
          </ul>
        </>
      )}
      <footer className="maud-card-foot">
        {hidden > 0 && <button type="button" className="maud-more" onClick={() => setAll(true)}>+ {hidden} more</button>}
        {all && topic.top && sum.segs.length > topic.top && <button type="button" className="maud-more" onClick={() => setAll(false)}>Show fewer</button>}
        {sum.none.o > 0 && (
          <button type="button" className="maud-none" onClick={() => open(`${topic.title} · not recorded`, `${NUM(sum.none.o)} people`, { list: topic.key, none: true })}>
            {NUM(sum.none.o)} not recorded yet
          </button>
        )}
      </footer>
    </article>
  )
}

export default function AudienceSection({ data, open, funnelLabels }) {
  const topics = useMemo(() => topicsFor(funnelLabels), [funnelLabels])
  const sums = useMemo(() => {
    if (!data) return {}
    return Object.fromEntries(topics.map((t) => [t.key, summarise(data.rows?.[t.key], t)]))
  }, [data, topics])
  const people = sums.hour ? sums.hour.total.o : 0
  // Anyone with at least one call detail recorded — the biggest recorded count across those topics.
  const withDetails = data ? Math.max(0, ...topics.filter((t) => t.fromCall).map((t) => sums[t.key].total.o - sums[t.key].none.o)) : 0
  return (
    <section className="ma-card maud" aria-label="Audience">
      <header className="maud-head">
        <div>
          <h2 className="maud-h2">Audience</h2>
          <p className="maud-sub">Who opted in and what they did next. Age to location come from the setters’ calls. Click any group to see its people.</p>
        </div>
        {data && (
          <div className="maud-cover" title="People with at least one detail recorded on a call">
            <b>{NUM(withDetails)}</b> of {NUM(people)} people have call details
            <span className="maud-cover-bar"><i style={{ width: `${pct(withDetails, people) || 0}%` }} /></span>
          </div>
        )}
      </header>
      <div className="maud-legend" aria-hidden="true">
        <span><i className="maud-key maud-key--lead" />Leads</span>
        <span><i className="maud-key maud-key--free" />Free leads</span>
        <span className="maud-legend-note">Converted = joined the programme · % of the group’s opt-ins</span>
      </div>
      {data === null && <p className="maud-empty">Loading the audience…</p>}
      {data === false && <p className="maud-empty maud-empty--err">Couldn’t load the audience. Try again.</p>}
      {data && (
        <div className="maud-grid">
          {topics.map((t) => <AudCard key={t.key} topic={t} sum={sums[t.key]} open={open} />)}
        </div>
      )}
    </section>
  )
}
