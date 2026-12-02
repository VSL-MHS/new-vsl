import React, { useCallback, useEffect, useRef, useState } from 'react'
import { afApi } from '../adminApi.js'
import { useRegister } from './register.js'
// Ad Farmer's own strip, imported (not copied) — adfarmer/ui/ticker.jsx, fed the server's band.
import Ticker from '../adfarmer/ui/ticker.jsx'
import './afnative.css'
import './af-shared.css'

/* The Ad Farmer ticker strip (Top and Poor / where the leads came from / editors / streaks),
   as a native admin piece under Ad Farmer's tab bar (rebuild phase 3, 2026-11-26). The band
   comes from the server (GET /af/api/figures/ticker → figures.js tickerFigures, with the
   register's own ticker settings); a change in its settings panel saves into the register
   and the band is read again. Read again every five minutes too, as new leads arrive. */

const EVERY_MS = 5 * 60 * 1000

export default function TickerBar() {
  const [tick, setTick] = useState(0)
  const later = useRef(null)
  const onSaved = useCallback(() => { clearTimeout(later.current); later.current = setTimeout(() => setTick((n) => n + 1), 300) }, [])
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), EVERY_MS)
    return () => { clearInterval(t); clearTimeout(later.current) }
  }, [])
  const { reg: data, update } = useRegister(onSaved)
  const [server, setServer] = useState(null)
  useEffect(() => {
    let alive = true
    afApi.figures('ticker').then((r) => alive && setServer(r)).catch(() => {})
    return () => { alive = false }
  }, [tick])
  const onOpenAd = useCallback((ad) => {
    const n = String((typeof ad === 'string' ? ad : ad?.number) || '').toUpperCase()
    if (!n) return
    try { window.__afAdsDataSeed = n } catch { /* */ }
    window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: 'adsdata' }))
  }, [])
  if (!data || !server || !server.hasRows) return null
  return <div className="afn afn-ticker"><Ticker data={data} rows={[]} spendRows={[]} update={update} onOpenAd={onOpenAd} server={server} /></div>
}
