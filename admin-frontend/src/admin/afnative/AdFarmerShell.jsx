import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Eye, MoreHorizontal, X } from 'lucide-react'
import { afApi } from '../adminApi.js'
import { useRegister } from './register.js'
// The old shell's own lists and pieces, imported (not copied): which tabs exist, which sit behind
// More, the More menu itself, and the phone dock.
import { BEHIND_MORE, DEFAULT_TAB, DESKTOP_ONLY, MOVED, NAV, NavMore, ON_BAR, TAB_IDS, navOf } from '../adfarmer/nav.jsx'
import Dock from '../adfarmer/ui/dock.jsx'
import { getCounters, nextAdNumber, padCode } from '../adfarmer/lib/model.js'
import { applyStatusChanges } from '../adfarmer/lib/spend.js'
import { applyChannelChanges } from '../adfarmer/lib/messaging.js'
import { SYNC_MINUTES } from '../adfarmer/lib/sync.js'
import { cx } from '../adfarmer/ui/bits.jsx'
import { setPhoneFilterExtra, useFilterHostCount } from '../phoneFilterExtra.js'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer's shell, native (rebuild phase 4, 2026-11-26). It replaces adfarmer/App.jsx inside
   its Shadow DOM — which, once every tab was a native page, only drew the tab bar and still
   downloaded every lead, spend and conversion row for nothing. This draws the same bar (the
   tabs on it and behind More, the tabs this admin may see, a solo tab, the phone menu and
   dock), the next free numbers in the admin header, and owns what the old shell owned:
   - the open tab (localStorage 'adfarmer.tab', 'adfarmer:goto', renamed tabs), told to the
     admin through onTabChange — the native pages draw beneath it;
   - the hand-offs between pages: an ad opened in the Library (af:open-in-library), a search
     there (af:explore-in-library), a Dashboard lane (af:open-lane → __afLaneFocus /
     af:lane-focus), a Builder seed (af:build-from-ladder), published as window.__afTabState /
     af:tab-state and cleared on af:seed-handled;
   - the status follow: every quarter of an hour while Marketing is open, each ad's status
     follows Ads Manager and messaging ads are marked (the server works out the changes —
     /af/api/figures/statusfollow — and they are saved through the rev-checked register). */

const TAB_KEY = 'adfarmer.tab'
const PHONE = '(max-width: 640px)'
const isPhone = () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches
function startTab() {
  let raw = ''
  try { raw = localStorage.getItem(TAB_KEY) || '' } catch { /* private mode */ }
  const id = MOVED[raw] || raw
  const tab = TAB_IDS.includes(id) ? id : DEFAULT_TAB
  return isPhone() && DESKTOP_ONLY.includes(tab) ? DEFAULT_TAB : tab
}
// The admin header's left slot on a desktop; null on a phone, where the numbers card stays on the page.
function useAdminHeadSlot() {
  const [el, setEl] = useState(null)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 761px)')
    const pick = () => setEl(mq.matches ? document.getElementById('vx-head-slot') : null)
    pick()
    mq.addEventListener('change', pick)
    return () => mq.removeEventListener('change', pick)
  }, [])
  return el
}

// Phone width (the same 760px the pages' Filter buttons appear at).
function usePhoneWidth() {
  const [on, setOn] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const f = () => setOn(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return on
}

export default function AdFarmerShell({ allowedTabs = null, soloTab = null, onTabChange = null, active = true }) {
  const [tab, setTabState] = useState(startTab)
  const setTab = useCallback((id) => {
    const want = MOVED[id] || id
    if (!TAB_IDS.includes(want)) return
    setTabState(want)
    try { localStorage.setItem(TAB_KEY, want) } catch { /* private mode */ }
  }, [])
  const navTab = navOf(tab)
  useEffect(() => { onTabChange?.(navTab) }, [navTab, onTabChange])

  // Which tabs this admin may see; a solo tab opens on its own with no bar.
  const navOk = (n) => !allowedTabs || allowedTabs.includes(n.id)
  const onBar = ON_BAR.filter(navOk)
  const behindMore = BEHIND_MORE.filter(navOk)
  const allowedKey = allowedTabs ? allowedTabs.join(',') : ''
  useEffect(() => {
    if (soloTab) { if (navTab !== soloTab) setTab(soloTab); return }
    if (allowedTabs && !allowedTabs.includes(navTab)) {
      const first = NAV.find((n) => allowedTabs.includes(n.id))
      if (first) setTab(first.id)
    }
  }, [soloTab, allowedKey, navTab]) // eslint-disable-line react-hooks/exhaustive-deps

  // The hand-offs. Seeds live here until the page that wanted them says it has used them.
  const [seeds, setSeeds] = useState({ focusAdId: null, librarySeed: null, builderSeed: null })
  useEffect(() => {
    const on = (type, fn) => { window.addEventListener(type, fn); return () => window.removeEventListener(type, fn) }
    const offs = [
      on('adfarmer:goto', (e) => setTab(e.detail)),
      on('af:open-in-library', (e) => { if (e?.detail) { setSeeds((s) => ({ ...s, focusAdId: e.detail })); setTab('library') } }),
      on('af:explore-in-library', (e) => { if (e?.detail) { setSeeds((s) => ({ ...s, librarySeed: e.detail })); setTab('library') } }),
      on('af:open-lane', (e) => {
        const lane = e?.detail
        if (!lane) return
        try { window.__afLaneFocus = lane; window.dispatchEvent(new CustomEvent('af:lane-focus', { detail: lane })) } catch { /* */ }
        setTab('ladder')
      }),
      on('af:build-from-ladder', (e) => {
        const d = e?.detail
        if (!d?.actionType) return
        setSeeds((s) => ({ ...s, builderSeed: { actionType: d.actionType, sourceAdIds: (d.ads || []).map((a) => a.id), toRung: d.toRung ?? null } }))
        setTab('builder')
      }),
      on('af:seed-handled', (e) => {
        const which = e?.detail
        setSeeds((s) => (which === 'focus' ? { ...s, focusAdId: null } : which === 'library' ? { ...s, librarySeed: null } : which === 'builder' ? { ...s, builderSeed: null } : s))
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [setTab])
  useEffect(() => {
    try {
      window.__afTabState = { tab, ...seeds }
      window.dispatchEvent(new CustomEvent('af:tab-state', { detail: window.__afTabState }))
    } catch { /* no window */ }
  }, [tab, seeds])

  // The register — for the next free numbers, the band switch, and the status follow.
  const { reg: data, update } = useRegister()

  // The status follow, on the old sweep's clock: on arrival, then every quarter of an hour,
  // only while Marketing is the page on screen.
  const lastFollow = useRef(0)
  useEffect(() => {
    if (!active) return undefined
    let alive = true
    const follow = () => {
      if (document.hidden || Date.now() - lastFollow.current < SYNC_MINUTES * 60 * 1000) return
      lastFollow.current = Date.now()
      afApi.figures('statusfollow').then((r) => {
        if (!alive || (!r?.changes?.length && !r?.channels?.length)) return
        afApi.editRegister((prev) => ({ ...prev, ads: applyChannelChanges(applyStatusChanges(prev.ads || [], r.changes || []), r.channels || []) })).catch(() => {})
      }).catch(() => {})
    }
    follow()
    const id = setInterval(follow, 60 * 1000)
    document.addEventListener('visibilitychange', follow)
    window.addEventListener('focus', follow)
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', follow); window.removeEventListener('focus', follow) }
  }, [active])

  // Phones: the bar's menu closes on Escape and on a tap outside.
  const [menuOpen, setMenuOpen] = useState(false)
  const barRef = useRef(null)
  useEffect(() => {
    if (!menuOpen) return undefined
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false) }
    const onDown = (e) => { if (!barRef.current?.contains(e.target)) setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown) }
  }, [menuOpen])

  const slotEl = useAdminHeadSlot()
  const headSlot = active ? slotEl : null
  const counters = data ? getCounters(data) : null
  const toolCard = data && (
    <div className={headSlot ? 'toolcard toolcard--head' : 'panel toolcard'}>
      <div className="counters" title="Next free numbers">
        <span className="counter counter--muted"><span className="counter__key">Next</span><span className="counter__val">{padCode('C', counters.lastCampaign + 1)}</span></span>
        <span className="counter counter--muted"><span className="counter__key">Set</span><span className="counter__val">{padCode('AS', counters.lastAdSet + 1)}</span></span>
        <span className="counter"><span className="counter__key">Ad</span><span className="counter__val">{nextAdNumber(data)}</span></span>
      </div>
      <div className="shell__actions">
        {data.settings?.ticker?.on === false && (
          <button type="button" className="icon-btn icon-btn--said"
            onClick={() => update((prev) => ({ ...prev, settings: { ...prev.settings, ticker: { ...prev.settings?.ticker, on: true } } }))}>
            <Eye size={14} /> Show band
          </button>
        )}
      </div>
    </div>
  )
  const pick = (id) => { setTab(id); setMenuOpen(false) }

  // Phones (the user's call, 2026-12-03): ONE row — Next · Set · Ad on the left, Filter (and ×
  // while a filter is in use) on the right. "Saved" and the ⋯ page menu are not drawn on a phone
  // (the bottom bar switches pages). Filter / × press the page's own phone filter buttons, which
  // are hidden on a phone: every page with filters has a PhoneFilterDrawer (Analytics, Lead
  // registry, and AfPhoneFilter on Results, Creative, Ads Data) — a bottom sheet with Apply and
  // Clear all, nothing applied until Apply. A page without one gets no Filter button.
  const phone = usePhoneWidth()
  const filterHosts = useFilterHostCount()
  const phoneRow = active && phone
  const hosted = phoneRow && filterHosts > 0
  const PAGE_FILTER = '.adf-wrap :is(.ma-mobfilter-wrap, .leads-mobfilter-wrap, .afn-mobfilter)'
  // Is a filter in use? The page shows its (hidden) × only then — watch for it.
  const [canClear, setCanClear] = useState(false)
  useEffect(() => {
    if (!phoneRow) { setCanClear(false); return undefined }
    const wrap = document.querySelector('.adf-wrap')
    if (!wrap) return undefined
    const look = () => setCanClear(Boolean(document.querySelector(`${PAGE_FILTER} .sd-mobclear`)))
    look()
    const mo = new MutationObserver(look)
    mo.observe(wrap, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [phoneRow, navTab]) // eslint-disable-line react-hooks/exhaustive-deps
  const openFilter = () => document.querySelector(`${PAGE_FILTER} .sd-mobfilter-btn`)?.click()
  const clearFilter = () => document.querySelector(`${PAGE_FILTER} .sd-mobclear`)?.click()
  const showBand = data && data.settings?.ticker?.on === false
  const extraNode = hosted && showBand ? (
    <div className="pfx">
      <button type="button" className="pfx-row pfx-btn"
        onClick={() => update((prev) => ({ ...prev, settings: { ...prev.settings, ticker: { ...prev.settings?.ticker, on: true } } }))}>
        <span className="pfx-lab"><Eye size={15} /> Show band</span>
      </button>
    </div>
  ) : null
  // A new node every render, so hand it over in an effect; cleared when the shell leaves.
  useEffect(() => { setPhoneFilterExtra(extraNode) })
  useEffect(() => () => setPhoneFilterExtra(null), [])
  const phoneBar = phoneRow && (
    <div className="afn-phonerow">
      {counters && (
        <div className="counters" title="Next free numbers">
          <span className="counter counter--muted"><span className="counter__key">Next</span><span className="counter__val">{padCode('C', counters.lastCampaign + 1)}</span></span>
          <span className="counter counter--muted"><span className="counter__key">Set</span><span className="counter__val">{padCode('AS', counters.lastAdSet + 1)}</span></span>
          <span className="counter"><span className="counter__key">Ad</span><span className="counter__val">{nextAdNumber(data)}</span></span>
        </div>
      )}
      {filterHosts > 0 && (
        <span className="afn-filterbtns">
        {canClear && (
          <button type="button" className="afn-clearx" onClick={clearFilter} aria-label="Clear filters" title="Clear filters">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        )}
        <button type="button" className="afn-filterbtn" onClick={openFilter} aria-haspopup="dialog">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg>
          Filter
        </button>
        </span>
      )}
    </div>
  )

  return (
    <div className="afn afn-shell shell shell--external">
      {phoneBar}
      {toolCard && !phoneRow && (headSlot ? createPortal(<div className="afn afhead">{toolCard}</div>, headSlot) : toolCard)}
      {!phoneRow && <div className="stickytop">
      <header className={cx('topbar', menuOpen && 'is-menu-open')} ref={barRef}>
        <button type="button" className="topbar__menubtn" aria-expanded={menuOpen} aria-controls="af-topbar-menu"
          aria-label={menuOpen ? 'Close' : 'Next numbers and backups'} onClick={() => setMenuOpen((o) => !o)}>
          {menuOpen ? <X size={18} /> : <MoreHorizontal size={18} />}
        </button>
        <div className="topbar__menu" id="af-topbar-menu">
          {!soloTab && (
            <nav className="nav">
              {onBar.map((item, i) => (
                <React.Fragment key={item.id}>
                  {i > 0 && <span className="nav__sep">|</span>}
                  <button type="button" className="nav__item" aria-current={navTab === item.id} onClick={() => pick(item.id)}>{item.label}</button>
                </React.Fragment>
              ))}
              {behindMore.length > 0 && (
                <>
                  <span className="nav__sep">|</span>
                  <NavMore tab={navTab} items={behindMore} onPick={pick} />
                </>
              )}
            </nav>
          )}
        </div>
        <span className="savestate" title="Everything is written."><span className="savestate__dot" />Saved</span>
      </header>
      </div>}
      <Dock items={NAV.filter(navOk)} tab={navTab} onPick={setTab} split={Boolean(data)} />
    </div>
  )
}
