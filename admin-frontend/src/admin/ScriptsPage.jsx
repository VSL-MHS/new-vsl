import { useEffect, useState } from 'react'
import { adminApi } from './adminApi.js'
import './lead-forms.css'

/* Settings → Script (the user's call, 2026-11-23). Two tabs along the top —
   Setter (the calling script) and HC (the Google Meet script) — each one big
   text box with its own Save. Saved in the DB (settings row call_scripts);
   saving one leaves the other as it is. Admins edit; others only read. */

const KINDS = [['setter', 'Setter', 'Setter calling script'], ['hc', 'HC', 'Health coach Google Meet script']]
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')

export default function ScriptsPage({ canEdit = true }) {
  const [saved, setSaved] = useState(null)        // { setter: {text, at, by}, hc: {…} }
  const [draft, setDraft] = useState({ setter: '', hc: '' })
  const [kind, setKind] = useState('setter')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    adminApi.scripts()
      .then((s) => { if (live) { setSaved(s); setDraft({ setter: s.setter?.text || '', hc: s.hc?.text || '' }) } })
      .catch((e) => { if (live) setErr(e?.message || 'Could not load the scripts') })
    return () => { live = false }
  }, [])
  useEffect(() => { setMsg('') }, [kind])

  const cur = saved?.[kind] || {}
  const dirty = saved && draft[kind] !== (cur.text || '')
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const s = await adminApi.saveScript(kind, draft[kind])
      setSaved(s); setDraft((d) => ({ ...d, [kind]: s[kind]?.text || '' }))
      setMsg('Saved.')
    } catch (e) { setErr(e?.message === 'admins only' ? 'Only an admin can change the scripts.' : (e?.message || 'Could not save')) }
    setBusy(false)
  }

  return (
    <div className="lfm">
      <header className="lfm-head">
        <div>
          <h2>Script</h2>
          <p>The setters’ calling script and the health coaches’ Google Meet script.</p>
        </div>
        <div className="lfm-seg" role="tablist" aria-label="Which script">
          {KINDS.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'is-on' : ''} onClick={() => setKind(k)}>
              {l}{saved && draft[k] !== (saved[k]?.text || '') ? <b title="Not saved">•</b> : null}
            </button>
          ))}
        </div>
      </header>

      {err && <div className="lfm-err">{err}</div>}
      {!saved && !err && <div className="lfm-empty">Loading…</div>}

      {saved && (
        <div className="lfm-card">
          <div className="lfm-card-head">
            <h3>{KINDS.find(([k]) => k === kind)[2]}</h3>
            <span>{cur.at ? `Last saved ${when(cur.at)}${cur.by ? ` by ${cur.by}` : ''}` : 'Not saved yet'}</span>
          </div>
          <div className="scr-body">
            <textarea className="lfm-input scr-text" value={draft[kind]} readOnly={!canEdit}
              placeholder={kind === 'setter' ? 'Type or paste the setter calling script…' : 'Type or paste the HC Google Meet script…'}
              onChange={(e) => { const v = e.target.value; setDraft((d) => ({ ...d, [kind]: v })); setMsg('') }} />
          </div>
          {canEdit && (
            <div className="scr-foot">
              <span className="scr-msg">{msg || (dirty ? 'Not saved' : '')}</span>
              <button type="button" className="lfm-btn" disabled={busy || !dirty} onClick={() => setDraft((d) => ({ ...d, [kind]: cur.text || '' }))}>Discard</button>
              <button type="button" className="lfm-btn lfm-btn--primary" disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
