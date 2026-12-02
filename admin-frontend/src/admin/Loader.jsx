// Reusable loading placeholder — a SKELETON (grey shimmering bars) in place of
// the old Meta Lottie animation (the user's call, 2026-11-15). Drop it wherever
// a section is fetching data, e.g. `{!rows ? <Loader inline /> : <table>…</table>}`.
//   inline  → three text-like bars, for table cells and small panels
//   default → a page-shaped skeleton (title, a row of cards, a few lines)
// `label` is optional words under it; `size` is kept for old call sites (unused).
export default function Loader({ label = '', inline = false }) {
  return (
    <div className={`adm-skel ${inline ? 'adm-skel--inline' : 'adm-skel--page'}`} role="status" aria-live="polite" aria-label={label || 'Loading'}>
      {inline ? (
        <>
          <span className="adm-skel-bar" style={{ width: '92%' }} />
          <span className="adm-skel-bar" style={{ width: '74%' }} />
          <span className="adm-skel-bar" style={{ width: '56%' }} />
        </>
      ) : (
        <>
          <span className="adm-skel-bar adm-skel-bar--title" />
          <div className="adm-skel-cards">
            <span className="adm-skel-card" /><span className="adm-skel-card" /><span className="adm-skel-card" />
          </div>
          <span className="adm-skel-bar" style={{ width: '96%' }} />
          <span className="adm-skel-bar" style={{ width: '88%' }} />
          <span className="adm-skel-bar" style={{ width: '64%' }} />
        </>
      )}
      {label && <span className="adm-loader-label">{label}</span>}
    </div>
  )
}
