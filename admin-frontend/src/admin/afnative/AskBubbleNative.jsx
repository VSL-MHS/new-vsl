import React, { useEffect, useMemo, useState } from 'react'
import { afApi } from '../adminApi.js'
import { normalizeData } from '../adfarmer/lib/model.js'
import { todayIso } from '../adfarmer/lib/daterange.js'
// Ad Farmer's own bubble and bot, imported (not copied) — adfarmer/ui/askbubble.jsx + askbot.jsx.
import AskBubble from '../adfarmer/ui/askbubble.jsx'
import './afnative.css'
import './af-shared.css'

/* The Ad Farmer Ask bot, as a native admin piece (rebuild phase 3, 2026-11-26). The same
   bubble and chat; the engine runs on the server (GET /af/api/figures/ask → figures.js
   askFigures, the advisor on the snapshot or the rules, against the bot's last `understood`;
   /figures/askhello for the greeting). The day's chat is still filed through Ad Farmer's
   own chat log, as before. */

export default function AskBubbleNative() {
  const [data, setData] = useState(null)
  const [hello, setHello] = useState(null)
  const currency = 'INR' // the account's money, as on every Ad Farmer page
  useEffect(() => {
    afApi.register().then((d) => setData(normalizeData(d))).catch(() => {})
    afApi.figures('askhello').then(setHello).catch(() => setHello({ cap: null, asks: [] }))
  }, [])
  const remote = useMemo(() => ({
    hello,
    ask: (q, before) => afApi.figures('ask', { q, last: before ? JSON.stringify(before) : '' }).then((r) => r.reply),
  }), [hello])
  if (!data) return null
  const ctx = { data, leadRows: [], spendRows: [], adFacts: null, today: todayIso(),
    fmt: (n) => `${currency === 'INR' ? '₹' : ''}${Math.round(Number(n) || 0).toLocaleString('en-IN')}` }
  return <div className="afn afn-ask"><AskBubble ctx={ctx} remote={remote} /></div>
}
