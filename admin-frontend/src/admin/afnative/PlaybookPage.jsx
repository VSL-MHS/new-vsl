import React, { useCallback, useEffect, useRef, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import { useRegister } from './register.js'
// Ad Farmer's own screen, imported (not copied) — adfarmer/views/Ladder.jsx with its
// Creative tracker and Ad tracker, fed the server's answers instead of every raw row.
import Ladder from '../adfarmer/views/Ladder.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Playbook, as a native admin page (rebuild phase 3, 2026-11-26).
   Ladder · Creative tracker · Ad tracker, as before. The screen says what it is showing
   (dates + this browser's prices; the creative and ad picked; the tracker's range) and the
   figures come from the server (adfarmer/lib/figures.js: ladderFigures, creativeTrackFigures +
   railFigures for its panel, adTrackFigures; factsFigures once for stills and copy). Decisions,
   placements and the funnel setup save through the register (useRegister), then the ladder is
   read again. A Dashboard lane arrives on window.__afLaneFocus / af:lane-focus; Build goes to
   the Builder through af:build-from-ladder; an ad opens on Ads Data. */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export default function PlaybookPage() {
  const [tick, setTick] = useState(0)
  const later = useRef(null)
  const onSaved = useCallback(() => { clearTimeout(later.current); later.current = setTimeout(() => setTick((n) => n + 1), 400) }, [])
  useEffect(() => () => clearTimeout(later.current), [])
  const { reg: data, err: regErr, update } = useRegister(onSaved)
  const [err, setErr] = useState('')
  const [metaOn, setMetaOn] = useState(false)
  const [facts, setFacts] = useState(null)
  useEffect(() => {
    afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false))
    afApi.figures('facts').then(setFacts).catch(() => setFacts({}))
  }, [])

  // The ladder: dates + prices from the screen, rows from the server.
  const [ladderQ, setLadderQ] = useState(null)
  const onQuery = useCallback((q) => setLadderQ((was) => (same(was, q) ? was : q)), [])
  const [ladder, setLadder] = useState({ loading: true })
  useEffect(() => {
    if (!ladderQ) return undefined
    let alive = true
    afApi.figures('ladder', { from: ladderQ.from || '', to: ladderQ.to || '', rules: JSON.stringify(ladderQ.rules || {}) })
      .then((r) => { if (alive) { setLadder(r); setErr('') } })
      .catch((e) => alive && setErr(e.message || 'Could not read the ladder'))
    return () => { alive = false }
  }, [ladderQ, tick])

  // Creative tracker: the creative searched for, and the ad open in its panel.
  const [trackQ, setTrackQ] = useState(null)
  const onTrackQuery = useCallback((q) => setTrackQ((was) => (same(was, q) ? was : q)), [])
  const [track, setTrack] = useState({})
  useEffect(() => {
    const target = String(trackQ?.target || '').toUpperCase()
    if (!target) return undefined
    let alive = true
    afApi.figures('track', { number: target }).then((r) => alive && setTrack((t) => ({ ...t, track: { number: target, result: r } }))).catch(() => {})
    return () => { alive = false }
  }, [trackQ?.target, tick])
  useEffect(() => {
    const shown = String(trackQ?.shown || '').toUpperCase()
    if (!shown) return undefined
    let alive = true
    afApi.figures('rail', { kind: 'ad', code: shown, days: 14 }).then((r) => alive && setTrack((t) => ({ ...t, panel: { number: shown, read: r.read, streak: r.streak } }))).catch(() => {})
    return () => { alive = false }
  }, [trackQ?.shown, tick])

  // Ad tracker: its range.
  const [rangeKey, setRangeKey] = useState(null)
  const onAdTrackQuery = useCallback((k) => setRangeKey(k), [])
  const [adTrack, setAdTrack] = useState(null)
  useEffect(() => {
    if (!rangeKey) return undefined
    let alive = true
    afApi.figures('adtrack', { range: rangeKey }).then((r) => alive && setAdTrack({ ...r, rangeKey })).catch(() => {})
    return () => { alive = false }
  }, [rangeKey, tick])

  // A Dashboard lane: what the Playbook opens on.
  const [lane, setLane] = useState(() => { try { return window.__afLaneFocus || null } catch { return null } })
  useEffect(() => {
    const on = (e) => setLane(e?.detail || null)
    window.addEventListener('af:lane-focus', on)
    return () => window.removeEventListener('af:lane-focus', on)
  }, [])
  const clearLane = useCallback(() => { try { window.__afLaneFocus = null } catch { /* */ } setLane(null) }, [])
  const onBuild = useCallback((actionType, ads, toRung = null) => {
    window.dispatchEvent(new CustomEvent('af:build-from-ladder', { detail: { actionType, ads: (ads || []).map((a) => ({ id: a.id })), toRung } }))
  }, [])
  const onOpenAd = useCallback((ad) => {
    const n = String((typeof ad === 'string' ? ad : ad?.number) || '').toUpperCase()
    if (!n) return
    try { window.__afAdsDataSeed = n } catch { /* */ }
    window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: 'adsdata' }))
  }, [])

  const problem = err || regErr
  if (!data || !facts) return <div className="afn">{problem ? <p className="afn-err">{problem}</p> : <Loader />}</div>
  return (
    <div className="afn">
      {problem && <p className="afn-err">{problem}</p>}
      <Ladder
        data={data} update={update} leadRows={[]} spendRows={[]} adFacts={facts} metaOn={metaOn}
        lane={lane} onClearLane={clearLane} onOpenAd={onOpenAd} onBuild={onBuild}
        server={ladder} onQuery={onQuery}
        trackServer={track} onTrackQuery={onTrackQuery}
        adTrackServer={adTrack} onAdTrackQuery={onAdTrackQuery}
      />
    </div>
  )
}
