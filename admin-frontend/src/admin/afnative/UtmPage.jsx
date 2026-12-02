import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { afApi, afFunnel } from '../adminApi.js'
import Loader from '../Loader.jsx'
import { useRegister } from './register.js'
// Ad Farmer's own screens, imported (not copied): the register's editors, fed the server's
// answers instead of the raw rows.
import Library from '../adfarmer/views/Library.jsx'
import Builder from '../adfarmer/views/Builder.jsx'
import Splits from '../adfarmer/views/Splits.jsx'
import { Confirm, cx } from '../adfarmer/ui/bits.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → UTM Library (Library · UTM Builder · Page Tests), as a native admin page
   (rebuild phase 3, 2026-11-26). The three screens are Ad Farmer's own; this page holds the
   register (useRegister — every add, edit, rename and page test saves through it), each ad's
   all-time opt-ins for the Library's chips (GET /af/api/figures/adstats), every page test's
   result (GET /af/api/figures/splits, with the redirect's clicks) and the code owners.
   Which of the three is open, and what other tabs hand over (an ad to focus, a search, a
   Builder seed), comes from Ad Farmer's own tab state (window.__afTabState / af:tab-state). */

const VIEWS = [['library', 'Library'], ['builder', 'UTM Builder'], ['splits', 'Page Tests']]
const readState = () => { try { return window.__afTabState || {} } catch { return {} } }
const go = (tab) => window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: tab }))
const handled = (which) => window.dispatchEvent(new CustomEvent('af:seed-handled', { detail: which }))

export default function UtmPage() {
  const [state, setState] = useState(readState)
  useEffect(() => {
    const on = (e) => setState(e?.detail || readState())
    window.addEventListener('af:tab-state', on)
    return () => window.removeEventListener('af:tab-state', on)
  }, [])
  const view = VIEWS.some(([k]) => k === state.tab) ? state.tab : 'library'

  const [tick, setTick] = useState(0)
  const later = useRef(null)
  const onSaved = useCallback(() => { clearTimeout(later.current); later.current = setTimeout(() => setTick((n) => n + 1), 600) }, [])
  useEffect(() => () => clearTimeout(later.current), [])
  const { reg: data, err: regErr, update } = useRegister(onSaved)
  const [err, setErr] = useState('')
  const [confirmDlg, setConfirmDlg] = useState(null)
  const askConfirm = useCallback((message, onYes) => setConfirmDlg({ message, onYes }), [])

  const [stats, setStats] = useState(null)
  useEffect(() => {
    let alive = true
    afApi.figures('adstats').then((r) => alive && setStats(new Map(Object.entries(r || {})))).catch(() => alive && setStats(null))
    return () => { alive = false }
  }, [tick])
  const [owners, setOwners] = useState({})
  useEffect(() => { afApi.splitOwners().then(setOwners) }, [tick])
  const foreignCodes = useMemo(() => {
    const funnelId = afFunnel()
    const out = new Set()
    for (const [code, owner] of Object.entries(owners || {})) if (owner && funnelId && owner !== funnelId) out.add(String(code).toUpperCase())
    return out
  }, [owners])
  const [splits, setSplits] = useState(null)
  useEffect(() => {
    if (view !== 'splits') return undefined
    let alive = true
    afApi.figures('splits').then((r) => { if (alive) { setSplits(r); setErr('') } }).catch((e) => alive && setErr(e.message || 'Could not read the page tests'))
    return () => { alive = false }
  }, [view, tick])

  const problem = err || regErr
  const fmt = (n) => `${(splits?.currency || 'INR') === 'INR' ? '₹' : ''}${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
  return (
    <div className="afn">
      <div className="stabs" role="tablist" aria-label="UTM Library">
        {VIEWS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} className={cx(view === k && 'is-on')} onClick={() => go(k)}>{label}</button>
        ))}
      </div>
      {problem && <p className="afn-err">{problem}</p>}
      {!data ? <Loader /> : (
        <>
          {/* Library and Builder stay mounted once seen, as before (a half-built ad is not lost on a look elsewhere). */}
          <div hidden={view !== 'library'}>
            <Library data={data} update={update} askConfirm={askConfirm} statsByAd={stats}
              focusId={state.focusAdId || null} onFocusHandled={() => handled('focus')}
              seedSearch={state.librarySeed || null} onSeedHandled={() => handled('library')} />
          </div>
          <div hidden={view !== 'builder'}>
            <Builder data={data} update={update} foreignCodes={foreignCodes} onDone={() => go('library')}
              seed={state.builderSeed || null} onSeedHandled={() => handled('builder')} />
          </div>
          {view === 'splits' && (splits
            ? <Splits data={data} update={update} askConfirm={askConfirm} foreignCodes={foreignCodes} server={splits} fmt={fmt} />
            : <Loader />)}
        </>
      )}
      {confirmDlg && <Confirm message={confirmDlg.message} onCancel={() => setConfirmDlg(null)} onConfirm={() => { confirmDlg.onYes(); setConfirmDlg(null) }} />}
    </div>
  )
}
