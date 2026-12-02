import { useEffect, useMemo, useState } from 'react'
import { adminApi } from './adminApi.js'
import './lead-forms.css'

/* Settings → Funnel Forms (the user's call, 2026-11-26). Every funnel with an
   ON / OFF switch. While a funnel is OFF, any new lead that still arrives in it
   (an old page left online, a shared link) is moved to the ON funnel picked here,
   within a minute (the "funnel-switch" job on the live server). Leads from before
   the switch-off stay where they are. Admins only.
   "Add funnel" (2026-11-27): an admin adds an UPLOAD-ONLY funnel — not linked to
   any website, form or sheet. Leads get in only by Sales → Leads Upload or Add
   lead; it appears in every funnel filter. It has no switch (nothing flows in by
   itself) and can be removed only while it holds no leads. */

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')
const hostOf = (u) => { try { return new URL(u).host + (new URL(u).pathname !== '/' ? new URL(u).pathname : '') } catch { return '' } }
const WHERE = { pennovate: 'Pennovate sheet import', incoming: 'Setter-created (inbound calls)', 'mdc-camp': 'Upload / Add lead', retargeting: 'Upload / Add lead' }

function Switch({ on, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`conv-toggle${on ? ' is-on' : ''}`} onClick={() => onChange(!on)}>
      <span className="conv-knob" />
    </button>
  )
}

export default function FunnelFormsPage({ canEdit = true }) {
  const [saved, setSaved] = useState(null)   // { funnels: [{key,label,site,on,moveTo,offAt,moved,lastMoved}], at, by }
  const [draft, setDraft] = useState({})     // key → { on, moveTo }
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)   // the "New funnel" card is open
  const [newName, setNewName] = useState('')
  const [addErr, setAddErr] = useState('')
  const [addBusy, setAddBusy] = useState(false)

  const fromSaved = (s) => Object.fromEntries(s.funnels.map((f) => [f.key, { on: f.on, moveTo: f.moveTo }]))
  useEffect(() => {
    let live = true
    adminApi.funnelSwitches()
      .then((s) => { if (live) { setSaved(s); setDraft(fromSaved(s)) } })
      .catch((e) => { if (live) setErr(e?.message === 'admins only' ? 'Only an admin can see this page.' : (e?.message || 'Could not load the funnels')) })
    return () => { live = false }
  }, [])

  const rows = saved?.funnels || []
  const custom = saved?.custom || []
  const reload = async () => { const s = await adminApi.funnelSwitches(); setSaved(s); setDraft((d) => ({ ...fromSaved(s), ...d })) }
  const addFunnel = async (e) => {
    e.preventDefault()
    const name = newName.trim()
    if (!name) { setAddErr('Type a name for the funnel.'); return }
    setAddBusy(true); setAddErr('')
    try {
      await adminApi.addFunnel(name)
      await reload()
      setNewName(''); setAdding(false); setMsg(`Added "${name}". Pick it when you upload leads or add a lead.`)
    } catch (e2) { setAddErr(e2?.message || 'Could not add the funnel') }
    setAddBusy(false)
  }
  const removeFunnel = async (f) => {
    setAddBusy(true); setErr('')
    try { await adminApi.deleteFunnel(f.value); await reload(); setMsg(`Removed "${f.label}".`) } catch (e2) { setErr(e2?.message || 'Could not remove the funnel') }
    setAddBusy(false)
  }
  const onKeys = rows.filter((f) => draft[f.key]?.on).map((f) => f.key)
  const label = (k) => rows.find((f) => f.key === k)?.label || k
  // An OFF funnel's target must be ON; fall back to 199 - MHS, else the first ON one.
  const targetOf = (k) => {
    const t = draft[k]?.moveTo
    if (t && draft[t]?.on) return t
    return onKeys.includes('199') ? '199' : onKeys[0] || ''
  }
  const dirty = useMemo(() => saved && rows.some((f) => {
    const d = draft[f.key] || {}
    return d.on !== f.on || (!d.on && targetOf(f.key) !== f.moveTo)
  }), [saved, draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const allOff = saved && !onKeys.length

  const setOn = (k, on) => { setDraft((d) => ({ ...d, [k]: { ...d[k], on } })); setMsg('') }
  const setTarget = (k, moveTo) => { setDraft((d) => ({ ...d, [k]: { ...d[k], moveTo } })); setMsg('') }
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const body = Object.fromEntries(rows.map((f) => [f.key, draft[f.key]?.on ? { on: true } : { on: false, moveTo: targetOf(f.key) }]))
      const s = await adminApi.saveFunnelSwitches(body)
      setSaved(s); setDraft(fromSaved(s)); setMsg('Saved. New leads in an OFF funnel move within a minute.')
    } catch (e) { setErr(e?.message === 'admins only' ? 'Only an admin can change the funnels.' : (e?.message || 'Could not save')) }
    setBusy(false)
  }

  return (
    <div className="lfm ffm">
      <header className="lfm-head">
        <div>
          <h2>Funnel Forms</h2>
          <p>Switch a funnel OFF and any new lead that still comes into it moves to the funnel you pick. Leads from before stay where they are.</p>
        </div>
        {canEdit && saved && !adding && (
          <button type="button" className="lfm-btn lfm-btn--primary ffm-add-btn" onClick={() => { setAdding(true); setAddErr(''); setMsg('') }}>+ Add funnel</button>
        )}
      </header>

      {adding && (
        <form className="lfm-card ffm-new" onSubmit={addFunnel}>
          <div className="lfm-card-head"><h3>New funnel</h3></div>
          <div className="ffm-new-body">
            <label className="ffm-new-field" htmlFor="ffm-new-name">
              <span>Funnel name</span>
              <input id="ffm-new-name" className="lfm-input" value={newName} maxLength={40} autoFocus
                placeholder="e.g. Diabetes Camp Dec" onChange={(e) => { setNewName(e.target.value); setAddErr('') }} />
            </label>
            <p className="ffm-new-note">Not linked to any website, form or sheet. Leads get into it only by <b>Leads Upload</b> or <b>Add lead</b>. It shows in every funnel filter.</p>
            {addErr && <div className="lfm-err">{addErr}</div>}
          </div>
          <div className="scr-foot">
            <span className="scr-msg" />
            <button type="button" className="lfm-btn" disabled={addBusy} onClick={() => { setAdding(false); setNewName(''); setAddErr('') }}>Cancel</button>
            <button type="submit" className="lfm-btn lfm-btn--primary" disabled={addBusy || !newName.trim()}>{addBusy ? 'Adding…' : 'Add funnel'}</button>
          </div>
        </form>
      )}

      {err && <div className="lfm-err">{err}</div>}
      {!saved && !err && <div className="lfm-empty">Loading…</div>}

      {saved && (
        <div className="lfm-card">
          <div className="lfm-card-head">
            <h3>Funnels</h3>
            <span>{saved.at ? `Last saved ${when(saved.at)}${saved.by ? ` by ${saved.by}` : ''}` : 'Every funnel is ON'}</span>
          </div>
          <div className="ffm-list">
            {rows.map((f) => {
              const d = draft[f.key] || {}
              return (
                <div key={f.key} className={`ffm-row${d.on ? '' : ' is-off'}`}>
                  <div className="ffm-name">
                    <strong>{f.label}</strong>
                    <small>{f.site ? hostOf(f.site) : WHERE[f.key] || ''}</small>
                  </div>
                  <div className="ffm-state">
                    <Switch on={!!d.on} label={`${f.label} ${d.on ? 'ON' : 'OFF'}`} disabled={!canEdit || busy} onChange={(v) => setOn(f.key, v)} />
                    <span className={`ffm-pill ${d.on ? 'is-on' : 'is-off'}`}>{d.on ? 'ON' : 'OFF'}</span>
                  </div>
                  <div className="ffm-move">
                    {d.on ? (
                      <span className="ffm-muted">Takes new leads</span>
                    ) : (
                      <label className="ffm-target">
                        <span>Move new leads to</span>
                        <select className="lfm-input" value={targetOf(f.key)} disabled={!canEdit || busy || !onKeys.length}
                          onChange={(e) => setTarget(f.key, e.target.value)}>
                          {onKeys.map((k) => <option key={k} value={k}>{label(k)}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="ffm-meta">
                    {!f.on && f.offAt && <span>OFF since {when(f.offAt)}</span>}
                    {f.moved > 0 && <span>{f.moved} lead{f.moved === 1 ? '' : 's'} moved{f.lastMoved ? ` · last ${when(f.lastMoved)}` : ''}</span>}
                  </div>
                </div>
              )
            })}
          </div>
          {canEdit && (
            <div className="scr-foot">
              <span className={`scr-msg${allOff ? ' ffm-warn' : ''}`}>{allOff ? 'Keep at least one funnel ON.' : (msg || (dirty ? 'Not saved' : ''))}</span>
              <button type="button" className="lfm-btn" disabled={busy || !dirty} onClick={() => { setDraft(fromSaved(saved)); setMsg('') }}>Discard</button>
              <button type="button" className="lfm-btn lfm-btn--primary" disabled={busy || !dirty || allOff} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          )}
        </div>
      )}

      {saved && custom.length > 0 && (
        <div className="lfm-card">
          <div className="lfm-card-head">
            <h3>Upload-only funnels</h3>
            <span>Added with “Add funnel” · leads come in by Leads Upload or Add lead</span>
          </div>
          <div className="ffm-list">
            {custom.map((f) => (
              <div key={f.value} className="ffm-row ffm-row--custom">
                <div className="ffm-name">
                  <strong>{f.label}</strong>
                  <small>Upload / Add lead only{f.at ? ` · added ${when(f.at)}${f.by ? ` by ${f.by}` : ''}` : ''}</small>
                </div>
                <div className="ffm-state"><span className="ffm-pill ffm-pill--upload">Upload</span></div>
                <div className="ffm-move"><span className="ffm-muted">{f.leads} lead{f.leads === 1 ? '' : 's'}</span></div>
                <div className="ffm-meta">
                  {canEdit && (f.leads > 0
                    ? <span title="A funnel that holds leads can't be removed">Holds leads · can't remove</span>
                    : <button type="button" className="lfm-btn lfm-btn--sm lfm-btn--danger ffm-remove" disabled={addBusy} onClick={() => removeFunnel(f)}>Remove</button>)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
