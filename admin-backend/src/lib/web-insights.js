// ============================================================
// Web insights — pulls REAL industry benchmarks + best-practice fixes from the
// internet to back each analytics finding with a sourced number.
//
// Uses a plain web-search API (NOT an AI/LLM API): Serper.dev by default, or
// Brave Search. Set the key in the backend .env:
//     WEB_SEARCH_API_KEY=your_key
//     WEB_SEARCH_PROVIDER=serper        # serper (default) | brave
// With no key the module is a no-op and the caller keeps its own rule-based
// solutions, so the engine still works fully offline.
//
// Every distinct query is cached in-memory for 24h, so a dashboard load almost
// always hits the cache — the network is touched only when a benchmark is new
// or stale. Failures are swallowed; a finding just renders without its benchmark.
// ============================================================

const PROVIDER = (process.env.WEB_SEARCH_PROVIDER || 'serper').toLowerCase()
const KEY = process.env.WEB_SEARCH_API_KEY || ''
const TTL_MS = 24 * 60 * 60 * 1000 // 24h
const cache = new Map() // query -> { at, results }

export const webSearchEnabled = () => Boolean(KEY)

async function providerSearch(query) {
  if (PROVIDER === 'brave') {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': KEY },
    })
    if (!r.ok) throw new Error(`brave ${r.status}`)
    const j = await r.json()
    return {
      answer: null,
      organic: ((j.web && j.web.results) || []).slice(0, 5).map((x) => ({ title: x.title, link: x.url, snippet: x.description })),
    }
  }
  // Serper (Google results)
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: 5, gl: 'in', hl: 'en' }),
  })
  if (!r.ok) throw new Error(`serper ${r.status}`)
  const j = await r.json()
  const answer = j.answerBox
    ? { snippet: j.answerBox.answer || j.answerBox.snippet, link: j.answerBox.link, title: j.answerBox.title }
    : null
  return {
    answer,
    organic: (j.organic || []).slice(0, 5).map((x) => ({ title: x.title, link: x.link, snippet: x.snippet })),
  }
}

// Cached single query with a hard timeout so a slow provider can't stall a load.
async function search(query) {
  if (!KEY) return null
  const hit = cache.get(query)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.results
  try {
    const results = await Promise.race([
      providerSearch(query),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
    ])
    cache.set(query, { at: Date.now(), results })
    return results
  } catch (e) {
    // Serve a stale value if we have one; else give up quietly.
    if (hit) return hit.results
    return null
  }
}

// Map a finding's area → a benchmark search query. Same area = same query, so
// many per-ad findings collapse to one cached search.
function queryFor(f) {
  switch (f.area) {
    case 'Revenue': return 'average ROAS benchmark digital advertising lead generation'
    case 'Consultation': return 'sales appointment booked show-up rate benchmark high ticket'
    case 'Closing': return 'high ticket coaching sales call close rate benchmark'
    case 'Payment': return /fail/i.test(f.title) ? 'online payment failure rate India UPI benchmark'
      : 'ecommerce checkout abandonment rate benchmark'
    case 'Landing page': return 'landing page conversion rate benchmark lead generation'
    case 'Efficiency': return 'cost per acquisition benchmark lead generation info product'
    case 'Ad': return 'facebook ads cost per lead CTR benchmark lead generation'
    case 'Creative': return 'facebook video ad hook rate 3 second view benchmark'
    default: return null
  }
}

// Pull the first meaningful number (%, ₹, $, or plain figure) out of the text so
// we can show "industry avg: X" rather than a wall of prose.
function extractFigure(text) {
  if (!text) return null
  const m = text.match(/(\d[\d,.]*\s?(?:%|percent|x)|(?:₹|\$|rs\.?\s?)\d[\d,.]*)/i)
  return m ? m[0].replace(/\s+/g, ' ').trim() : null
}
function trimSnippet(s, n = 180) {
  if (!s) return ''
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

// Enrich findings in place with { benchmark: { figure, text, source:{title,url} } }.
// Runs one search per distinct area, in parallel, top findings only.
export async function enrichFindings(findings, limit = 8) {
  if (!KEY || !Array.isArray(findings) || !findings.length) return findings
  const top = findings.slice(0, limit)
  const queries = [...new Set(top.map(queryFor).filter(Boolean))]
  const byQuery = new Map()
  await Promise.all(queries.map(async (q) => { byQuery.set(q, await search(q)) }))
  for (const f of top) {
    const q = queryFor(f)
    const res = q && byQuery.get(q)
    if (!res) continue
    const best = res.answer || res.organic[0]
    if (!best || !best.snippet) continue
    f.benchmark = {
      figure: extractFigure(res.answer?.snippet) || extractFigure(best.snippet),
      text: trimSnippet(best.snippet),
      source: best.link ? { title: trimSnippet(best.title || new URL(best.link).hostname, 80), url: best.link } : null,
    }
    // A couple of extra reading links (deduped by host).
    const seen = new Set(best.link ? [new URL(best.link).hostname] : [])
    f.sources = res.organic
      .filter((o) => { try { const h = new URL(o.link).hostname; if (seen.has(h)) return false; seen.add(h); return true } catch { return false } })
      .slice(0, 2)
      .map((o) => ({ title: trimSnippet(o.title, 80), url: o.link }))
  }
  return findings
}
