import React, { useCallback, useEffect, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import { useRegister } from './register.js'
// Ad Farmer's own screen, imported (not copied) — adfarmer/views/MarketingBoard.jsx, fed the
// server's answer instead of every lead and spend row.
import MarketingBoard from '../adfarmer/views/MarketingBoard.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Marketing Board, as a native admin page (rebuild phase 3, 2026-11-26).
   Every ad and ad set with every column, as before. The screen says which dates (onQuery);
   every ad and ad set over them comes from the server (GET /af/api/figures/board →
   adfarmer/lib/figures.js boardFigures). An ad opens in the UTM Library, as before. */

export default function BoardPage() {
  const { reg: data, err: regErr } = useRegister()
  const [query, setQuery] = useState(null)
  const onQuery = useCallback((q) => setQuery((was) => (was && was.from === q.from && was.to === q.to ? was : q)), [])
  const [server, setServer] = useState(null)
  const [err, setErr] = useState('')
  const [metaOn, setMetaOn] = useState(false)
  const [facts, setFacts] = useState(null)
  useEffect(() => {
    afApi.metaStatus().then((m) => setMetaOn(Boolean(m?.configured))).catch(() => setMetaOn(false))
    afApi.figures('facts').then(setFacts).catch(() => setFacts({}))
  }, [])
  useEffect(() => {
    if (!query) return undefined
    let alive = true
    afApi.figures('board', { from: query.from || '', to: query.to || '' }).then((r) => { if (alive) { setServer({ ...r, from: query.from || '', to: query.to || '' }); setErr('') } })
      .catch((e) => alive && setErr(e.message || 'Could not read the board'))
    return () => { alive = false }
  }, [query])
  const onOpenAd = useCallback((ad) => window.dispatchEvent(new CustomEvent('af:open-in-library', { detail: ad?.id })), [])

  const problem = err || regErr
  if (!data || !facts) return <div className="afn">{problem ? <p className="afn-err">{problem}</p> : <Loader />}</div>
  // Only the answer for the dates on screen — and, until it comes, an empty board rather than wrong figures.
  const ready = server && query && server.from === (query.from || '') && server.to === (query.to || '')
  return (
    <div className="afn">
      {problem && <p className="afn-err">{problem}</p>}
      <MarketingBoard data={data} leadRows={[]} spendRows={[]} adFacts={facts} metaOn={metaOn} onOpenAd={onOpenAd}
        server={ready ? server : { all: [], sets: [] }} onQuery={onQuery} />
    </div>
  )
}
