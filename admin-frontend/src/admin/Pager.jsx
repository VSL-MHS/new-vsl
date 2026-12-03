// One numbered pager for every list in every login (the user's call, 2026-12-02):
//   ←  1  2  3  4  5  …  12  →
// The current page sits in a filled circle; first and last are always shown, the
// pages around the current one in between, gaps folded into "…" (never more than
// seven slots, however many pages). `page` is 1-based.
import './pager.css'

// [1, 2, 3, 4, 5, '…', 12] for page 1 of 12; [1, '…', 5, 6, 7, '…', 12] for page 6.
export function pagerSlots(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
  if (page <= 4) return [1, 2, 3, 4, 5, '…', pages]
  if (page >= pages - 3) return [1, '…', pages - 4, pages - 3, pages - 2, pages - 1, pages]
  return [1, '…', page - 1, page, page + 1, '…', pages]
}

const Arrow = ({ dir }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {dir === 'prev' ? <path d="M19 12H5M11 6l-6 6 6 6" /> : <path d="M5 12h14M13 6l6 6-6 6" />}
  </svg>
)

// info = optional text on the left ("1–25 of 300"); hidden when there's one page
// unless `always`.
export default function Pager({ page, pages, onPage, busy = false, info = null, always = false, className = '' }) {
  const n = Math.max(1, Number(pages) || 1)
  const p = Math.min(Math.max(1, Number(page) || 1), n)
  if (n <= 1 && !always) return info ? <div className={`pgr ${className}`}><span className="pgr-info">{info}</span></div> : null
  const go = (x) => { if (!busy && x >= 1 && x <= n && x !== p) onPage(x) }
  return (
    <nav className={`pgr ${className}`} aria-label="Pages">
      {info && <span className="pgr-info">{info}</span>}
      <div className="pgr-nums">
        <button type="button" className="pgr-arrow" disabled={busy || p <= 1} onClick={() => go(p - 1)} aria-label="Previous page"><Arrow dir="prev" /></button>
        {pagerSlots(p, n).map((s, i) => (s === '…'
          ? <span key={`gap${i}`} className="pgr-gap" aria-hidden="true">…</span>
          : (
            <button key={s} type="button" className={`pgr-num${s === p ? ' is-on' : ''}`} disabled={busy && s !== p}
              aria-current={s === p ? 'page' : undefined} aria-label={`Page ${s}`} onClick={() => go(s)}>{s}</button>
          )))}
        <button type="button" className="pgr-arrow" disabled={busy || p >= n} onClick={() => go(p + 1)} aria-label="Next page"><Arrow dir="next" /></button>
      </div>
    </nav>
  )
}
