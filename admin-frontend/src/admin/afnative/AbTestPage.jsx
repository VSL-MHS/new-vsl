import React, { useCallback, useEffect, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
// Ad Farmer's own screen, imported (not copied) — adfarmer/views/AbTest.jsx, fed the
// server's answer instead of every lead, spend and click row.
import AbTest from '../adfarmer/views/AbTest.jsx'
import { normalizeData } from '../adfarmer/lib/model.js'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → A/B Testing, as a native admin page (rebuild phase 3, 2026-11-26).
   One page test, Summary or Full analysis, as before. The screen says which test and which
   dates it is showing (onQuery); the figures for them come from the server
   (GET /af/api/figures/abtest → adfarmer/lib/figures.js abtestFigures: splitResult, the
   running series, the click days and the split check, with the redirect's own click tally). */

export default function AbTestPage() {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [query, setQuery] = useState(null)
  const [figures, setFigures] = useState(null)
  useEffect(() => {
    const load = () => afApi.register().then((d) => setData(normalizeData(d))).catch((e) => setErr(e.message || 'Could not load the register'))
    load()
    window.addEventListener('af:register-changed', load)
    return () => window.removeEventListener('af:register-changed', load)
  }, [])
  const onQuery = useCallback((q) => setQuery((was) => (was && was.from === q.from && was.to === q.to && was.code === q.code ? was : q)), [])
  useEffect(() => {
    if (!query || !query.code) return undefined
    let alive = true
    afApi.figures('abtest', { from: query.from || '', to: query.to || '', code: query.code })
      .then((r) => alive && setFigures({ ...r, from: query.from || '', to: query.to || '' }))
      .catch((e) => alive && setErr(e.message || 'Could not load the test'))
    return () => { alive = false }
  }, [query])

  if (err && !data) return <div className="afn"><p className="afn-err">{err}</p></div>
  if (!data) return <div className="afn"><Loader /></div>
  // Only the answer for what the screen is showing now — never last test's figures under this one.
  const ready = figures && query && figures.code === query.code && figures.from === (query.from || '') && figures.to === (query.to || '')
  const currency = figures?.currency || 'INR'
  return (
    <div className="afn">
      {err && <p className="afn-err">{err}</p>}
      <AbTest data={data} figures={ready ? figures : null} onQuery={onQuery}
        fmt={(n) => `${currency === 'INR' ? '₹' : ''}${Math.round(Number(n) || 0).toLocaleString('en-IN')}`} />
    </div>
  )
}
