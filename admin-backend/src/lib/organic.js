// Sales → Organic (the user's call, 2026-11-18): the ORGANIC dashboard (Lead
// Generation + Conversion) that used to run as its own little Node server
// (organic-dashboard.zip: refresh.js + build-data.js + build-paid.js). The same
// Google Sheet is read the same way — its public gviz CSV export — and turned into
// the same three aggregates the dashboard page draws from:
//   LEADS  ← LEAD GENERATION tab            (build-data.js)
//   PAID   ← ORGANIC PAID + L2-PAID tabs    (build-paid.js)
//   SALARY ← SALARY tab, monthly VALUE + joining date only (refresh.js)
// Differences from the standalone copy: nothing is written to disk (the old
// server kept the raw rows, phone numbers included, in CSV files next to it),
// and the page asks this server, behind the admin sign-in, instead of a
// separate open port. The aggregates carry no phone numbers or names.
//
// The builders below are the originals with file reads/writes swapped for
// arguments/return values — keep them byte-for-byte in logic so the numbers stay
// the ones the team already knows from the standalone dashboard.
import crypto from 'node:crypto'

const SHEET_ID = process.env.ORGANIC_SHEET_ID || '1tJrsnDJqWx0YPTi9N2PoIUwBFfnoBLAuol5OTvO2iPc'
const tabUrl = (tab) => `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`
const FRESH_MS = 60 * 1000 // pulls within a minute of the last one are shared

const M = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }

// RFC-4180-ish CSV parser (quotes, doubled quotes, CRLF) — refresh.js / build-paid.js.
export function parseCsv(t) {
  const rows = []; let r = [], f = '', q = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (q) { if (c == '"') { if (t[i + 1] == '"') { f += '"'; i++ } else q = false } else f += c }
    else if (c == '"') q = true
    else if (c == ',') { r.push(f); f = '' }
    else if (c == '\n' || c == '\r') { if (c == '\r' && t[i + 1] == '\n') i++; r.push(f); f = ''; rows.push(r); r = [] }
    else f += c
  }
  if (f || r.length) { r.push(f); rows.push(r) }
  return rows
}

// LEAD GENERATION tab → the 4-column text both builders read (refresh.js toLeadCsv).
export function toLeadCsv(t) {
  const out = ['LEAD GENERATED,PHONE NUMBER,SHEET NAME,MONTH']
  for (const r of parseCsv(t).slice(1)) {
    const d = (r[0] || '').trim()
    if (!/^(\d\d-\w{3}-\d{4}|\d+\/\d+\/\d{4}.*)$/.test(d)) continue
    let ph = (r[1] || '').trim(); if (!ph) ph = (r[6] || '').trim()
    out.push([d, ph.replace(/[^\d+]/g, ''), (r[2] || '').trim(), (r[3] || '').trim()].join(','))
  }
  return out.join('\n') + '\n'
}

// build-data.js — daily leads per source, unique numbers (overall, first-seen
// month, per source, per month).
export function buildLeads(text) {
  const daily = {}, phones = new Set(), recs = []; let total = 0
  for (const line of text.split(/\r?\n/)) {
    let m = line.match(/^(\d\d)-(\w{3})-(\d{4}),([^,]*),([^,]*),/), iso
    if (m) { iso = `${m[3]}-${String(M[m[2]] + 1).padStart(2, '0')}-${m[1]}` }
    else if ((m = line.match(/^(\d+)\/(\d+)\/(\d{4})[ ,]([^,]*,)?/))) {
      const q = line.match(/^[^,]*,([^,]*),([^,]*),/); if (!q) continue
      iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; m = [null, 0, 0, 0, q[1], q[2]]
    } else continue
    const src = m[5].trim()
    ;(daily[iso] ||= {})[src] = (daily[iso][src] || 0) + 1
    const ph = m[4].replace(/\D/g, '').slice(-10); phones.add(ph); recs.push({ iso, src, ph })
    total++
  }
  const sources = [...new Set(Object.values(daily).flatMap(Object.keys))].sort()
  const sorted = Object.fromEntries(Object.entries(daily).sort())
  recs.sort((a, c) => a.iso.localeCompare(c.iso))
  const seen = new Set(), uniqueByMonth = {}, srcSets = {}
  for (const r of recs) {
    (srcSets[r.src] ||= new Set()).add(r.ph)
    if (!seen.has(r.ph)) { seen.add(r.ph); const mo = r.iso.slice(0, 7); uniqueByMonth[mo] = (uniqueByMonth[mo] || 0) + 1 }
  }
  const uniqueBySource = Object.fromEntries(Object.entries(srcSets).map(([k, v]) => [k, v.size]))
  const mSets = {}
  for (const r of recs) { const mo = r.iso.slice(0, 7); const o = (mSets[mo] ||= { all: new Set() }); o.all.add(r.ph); (o[r.src] ||= new Set()).add(r.ph) }
  const uniqueM = Object.fromEntries(Object.entries(mSets).map(([mo, o]) => [mo, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.size]))]))
  // Every lead row as [day offset, source index, person number] (2026-12-01): the page's ONE date
  // filter counts unique leads for ANY range from these. Person numbers are anonymous (no phones).
  const d0 = recs.length ? recs[0].iso : null, pidOf = new Map()
  const t0 = d0 ? Date.parse(`${d0}T00:00:00Z`) : 0
  const rec = { d0, r: recs.map((x) => [Math.round((Date.parse(`${x.iso}T00:00:00Z`) - t0) / 864e5), sources.indexOf(x.src),
    pidOf.has(x.ph) ? pidOf.get(x.ph) : (pidOf.set(x.ph, pidOf.size), pidOf.size - 1)]) }
  return { sources, daily: sorted, total, unique: phones.size, uniqueByMonth, uniqueBySource, uniqueM, rec }
}

// build-paid.js — L1 / L2 paid per day, split by the lead's source (form / call),
// L2 cohorts by first-lead month. `l2Text` is the L2-PAID tab (null = fall back
// to the ORGANIC PAID tab's own "L2 PAID" column, as the original did).
// NB: two key cleaners below strip the letter "D" (/D/g), not non-digits — that
// is how the original wrote them; left alone so the L2 matching (and so every L2
// number) stays exactly what the standalone dashboard showed.
export function buildPaid(paidText, leadText, l2Text) {
  const rows = parseCsv(paidText).slice(1).filter((r) => r.length > 7)
  const srcOf = {}, firstLead = {}, firstSrc = {}
  for (const line of leadText.split(/\r?\n/)) {
    let m = line.match(/^(\d\d)-(\w{3})-(\d{4}),([^,]*),([^,]*),/), ph, s
    if (m) { ph = m[4]; s = m[5] }
    else if ((m = line.match(/^(\d+)\/(\d+)\/(\d{4})[ ,]/))) { const q = line.match(/^[^,]*,([^,]*),([^,]*),/); if (!q) continue; ph = q[1]; s = q[2] }
    else continue
    const pk = ph.replace(/\D/g, '').slice(-10); (srcOf[pk] ||= new Set()).add(s.trim())
    const iso = m[2] && isNaN(m[2]) ? `${m[3]}-${String(M[m[2]] + 1).padStart(2, '0')}` : `${m[3]}-${m[1].padStart(2, '0')}`
    if (!firstLead[pk] || iso < firstLead[pk]) { firstLead[pk] = iso; firstSrc[pk] = s }
  }
  const l2set = new Set()
  if (l2Text != null) for (const r of parseCsv(l2Text).slice(1)) for (const x of [r[2], r[4]]) { const k = (x || '').replace(/D/g, '').slice(-10); if (k) l2set.add(k) }
  const split = {}, splitS = {}, splitX = {}, splitXD = {}; const daily = {}, d2 = {}; let l1 = 0, l2 = 0, mF = 0, mC = 0, mBoth = 0, unmatched = 0
  for (const r of rows) {
    const m = r[4].match(/^(\d\d)-(\w{3})-(\d{4})$/); if (!m) continue
    const iso = `${m[3]}-${String(M[m[2]] + 1).padStart(2, '0')}-${m[1]}`
    const o = (daily[iso] ||= { l1: 0, l2: 0, l1f: 0, l2f: 0, l1c: 0, l2c: 0, l1u: 0, l2u: 0 })
    const keys0 = [r[5], r[1], r[6], r[2]].map((x) => x.replace(/D/g, '').slice(-10)).filter(Boolean)
    const isL2 = l2set.size ? keys0.some((k) => l2set.has(k)) : /L2 PAID/i.test(r[7])
    const ty = r[11] || '', tF = /FORM/i.test(ty), tC = /CALL/i.test(ty)
    o.tf = (o.tf || 0) + (tF ? 1 : 0); o.tc = (o.tc || 0) + (tC ? 1 : 0)
    if (isL2) { o.l2tf = (o.l2tf || 0) + (tF ? 1 : 0); o.l2tc = (o.l2tc || 0) + (tC ? 1 : 0) }
    const m2 = (r[8] || '').match(/^(\d\d)-(\w{3})-(\d{4})$/)
    if (isL2 && m2) { const i2 = m2[3] + '-' + String(M[m2[2]] + 1).padStart(2, '0') + '-' + m2[1]; const q = (d2[i2] ||= { n: 0, tf: 0, tc: 0 }); q.n++; if (tF) q.tf++; if (tC) q.tc++ }
    const keys = [r[5], r[1], r[6], r[2]].map((x) => x.replace(/\D/g, '').slice(-10)).filter(Boolean)
    const s = keys.map((k) => srcOf[k]).find(Boolean)
    const f = !!s && [...s].some((x) => /FORM/i.test(x)), c = !!s && [...s].some((x) => /CALL/i.test(x))
    {
      const lm = keys.map((k) => firstLead[k]).find(Boolean) || 'none'
      if (isL2) {
        const m2k = m2 ? m2[3] + '-' + String(M[m2[2]] + 1).padStart(2, '0') : iso.slice(0, 7)
        const sp = (split[m2k] ||= {}); sp[lm] = (sp[lm] || 0) + 1
        const fk = keys.find((k) => firstLead[k]), fs0 = fk ? firstSrc[fk] : '', cat = /FORM/i.test(fs0) ? 'form' : /CALL/i.test(fs0) ? 'call' : 'none'
        const ss = (splitS[m2k] ||= {}); ss[cat] = (ss[cat] || 0) + 1
        const sx = ((splitX[m2k] ||= {})[iso.slice(0, 7)] ||= { form: 0, call: 0, none: 0 }); sx[cat]++
        // …the same split by the L2 paid DAY (2026-12-01), for the page's date range filter
        const d2k = m2 ? `${m2[3]}-${String(M[m2[2]] + 1).padStart(2, '0')}-${m2[1]}` : iso
        const sxd = ((splitXD[d2k] ||= {})[iso.slice(0, 7)] ||= { form: 0, call: 0, none: 0 }); sxd[cat]++
      }
    }
    o.l1++; l1++; if (isL2) { o.l2++; l2++ }
    if (f) { o.l1f++; if (isL2) o.l2f++ }
    if (c) { o.l1c++; if (isL2) o.l2c++ }
    if (!f && !c) { o.l1u++; if (isL2) o.l2u++ }
    if (f && c) mBoth++; else if (f) mF++; else if (c) mC++; else unmatched++
  }
  const sortObj = (o) => Object.fromEntries(Object.entries(o).sort())
  return { splitX: sortObj(splitX), splitXD: sortObj(splitXD), splitS: sortObj(splitS), split: sortObj(split), daily: sortObj(daily), d2: sortObj(d2), l1, l2, match: { form: mF, call: mC, both: mBoth, unmatched } }
}

// SALARY tab → [{ v: monthly VALUE, j: joining date }] (no names) — refresh.js.
export function buildSalary(t) {
  const rows = parseCsv(t), h = rows[0].map((x) => x.replace(/\s+/g, ' ').trim().toUpperCase())
  const iv = h.indexOf('VALUE'), ij = h.findIndex((x) => x.startsWith('JOINING'))
  if (iv < 0 || ij < 0) throw new Error('SALARY columns not found')
  const out = []
  for (const r of rows.slice(1)) {
    const v = parseFloat((r[iv] || '').replace(/[^\d.]/g, '')); const m = (r[ij] || '').trim().match(/^(\d+)-(\w{3})-(\d{4})$/)
    if (!(v > 0) || !m || !(m[2] in M)) continue
    out.push({ v, j: m[3] + '-' + String(M[m[2]] + 1).padStart(2, '0') + '-' + m[1].padStart(2, '0') })
  }
  if (!out.length) throw new Error('SALARY empty')
  return out
}

async function getTab(tab) {
  const res = await fetch(tabUrl(tab), { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(tab + ' HTTP ' + res.status)
  const t = await res.text()
  if (t.trimStart().startsWith('<')) throw new Error(tab + ' returned HTML (sheet not shared?)')
  return t
}

// Raw tab texts → the three aggregates, with the original's sanity checks so a
// broken or half-empty pull never replaces good data.
export function buildAll({ lead, paid, l2, salary }, prevSalary = null) {
  const leadCsv = toLeadCsv(lead)
  if (leadCsv.split('\n').length < 500) throw new Error('LEAD GENERATION looks too small')
  if (parseCsv(paid).length < 50 || !/L1 PAID/i.test(paid.slice(0, 300))) throw new Error('ORGANIC PAID looks wrong')
  if (parseCsv(l2).length < 50) throw new Error('L2-PAID looks wrong')
  let SALARY = prevSalary
  if (salary) { try { SALARY = buildSalary(salary) } catch { /* keep the last good salary, like the original */ } }
  return { LEADS: buildLeads(leadCsv), PAID: buildPaid(paid, leadCsv, l2), SALARY }
}

let cache = null      // { LEADS, PAID, SALARY, ver, updatedAt } — last good pull
let lastTry = 0, lastError = '', inflight = null

async function pull() {
  try {
    const [lead, paid, l2, salary] = await Promise.all([getTab('LEAD GENERATION'), getTab('ORGANIC PAID'), getTab('L2-PAID'), getTab('SALARY').catch(() => null)])
    const data = buildAll({ lead, paid, l2, salary }, cache?.SALARY ?? null)
    const ver = crypto.createHash('md5').update(JSON.stringify(data)).digest('hex').slice(0, 12)
    cache = { ...data, ver, updatedAt: Date.now() }
    lastError = ''
  } catch (e) {
    lastError = e?.message || String(e)
    console.warn('[organic] sheet pull failed, serving the last data:', lastError)
  } finally {
    lastTry = Date.now()
  }
}

// The dashboard's data: pulled fresh when the last pull is over a minute old
// (one pull at a time, shared by every caller). If the sheet can't be read the
// last good data comes back with ok:false. Throws only when there has never been
// a good pull since this server started.
export async function getOrganic({ force = false } = {}) {
  if (!inflight && (force || !cache || Date.now() - lastTry > FRESH_MS)) inflight = pull().finally(() => { inflight = null })
  if (inflight) await inflight
  if (!cache) throw new Error(lastError || 'Organic sheet not loaded yet')
  return { ok: !lastError, error: lastError || undefined, ...cache }
}
