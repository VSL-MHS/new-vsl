import { useEffect, useMemo, useState } from 'react'
import { adminApi } from './adminApi.js'
import { EMPTY_LEAD_FORMS, FIELD_TYPES, setLeadFormsCache, PRICE_LEVELS } from './leadForms.jsx'
import './lead-forms.css'

/* Settings → Forms (the user's call, 2026-11-23). Every question on the setter
   lead form and the coach 1:1 form, in order:
   · built-in questions show their options; the free lists (sugar level, age,
     reasons, EMI provider …) take EXTRA options; lists the counts depend on
     (call status, 1:1 status, level, payment mode) are locked
   · ADDED fields — any number per form, text / number / dropdown / buttons /
     yes-no / date, optionally required, hideable — show at the end of the form
   One Save writes the whole set-up; open forms pick it up straight away.

   `builtins` comes from Admin.jsx (the forms' own lists), so this page always
   shows exactly what the forms use. */

const FORMS = [['setter', 'Setter lead form'], ['coach', 'Health coach 1:1 form']]
const typeLabel = Object.fromEntries(FIELD_TYPES)
const newId = (label) => `f_${String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'field'}_${Math.random().toString(36).slice(2, 6)}`
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Type a value, Enter (or Add) puts it on the list.
function AddChip({ onAdd, placeholder = 'Add an option' }) {
  const [v, setV] = useState('')
  const add = () => { const t = v.trim(); if (t) { onAdd(t); setV('') } }
  return (
    <span className="lfm-addchip">
      <input value={v} maxLength={60} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
      <button type="button" onClick={add} disabled={!v.trim()} aria-label="Add option">+</button>
    </span>
  )
}

function Chips({ base = [], extra = [], onRemove, limit = 0 }) {
  const [all, setAll] = useState(false)
  const shown = limit && !all && base.length > limit ? base.slice(0, limit) : base
  return (
    <>
      {shown.map((o) => <span className="lfm-chip" key={`b:${o}`}>{o}</span>)}
      {limit > 0 && base.length > limit && (
        <button type="button" className="lfm-more" onClick={() => setAll((x) => !x)}>{all ? 'Show less' : `+${base.length - limit} more`}</button>
      )}
      {extra.map((o) => (
        <span className="lfm-chip lfm-chip--added" key={`x:${o}`} title="Added in Settings → Forms">
          {o}
          {onRemove && <button type="button" aria-label={`Remove ${o}`} onClick={() => onRemove(o)}>×</button>}
        </span>
      ))}
    </>
  )
}

// Add / edit one added field.
function FieldEditor({ initial, onSave, onCancel }) {
  const [x, setX] = useState(initial || { label: '', type: 'text', options: [], required: false, active: true, hint: '' })
  const needsOpts = ['dropdown', 'pills'].includes(x.type)
  const ok = x.label.trim() && (!needsOpts || x.options.length > 0)
  return (
    <div className="lfm-editor">
      <div className="lfm-editor-row">
        <label className="lfm-lab">Question
          <input className="lfm-input" value={x.label} maxLength={80} autoFocus placeholder="e.g. Diabetes since (years)"
            onChange={(e) => setX({ ...x, label: e.target.value })} />
        </label>
        <label className="lfm-lab">Answer type
          <select className="lfm-input" value={x.type} onChange={(e) => setX({ ...x, type: e.target.value })}>
            {FIELD_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>
      {needsOpts && (
        <div className="lfm-lab">Options
          <div className="lfm-chips">
            <Chips extra={x.options} onRemove={(o) => setX({ ...x, options: x.options.filter((y) => y !== o) })} />
            <AddChip onAdd={(o) => { if (!x.options.some((y) => y.toLowerCase() === o.toLowerCase())) setX({ ...x, options: [...x.options, o] }) }} />
          </div>
        </div>
      )}
      <label className="lfm-lab">Hint <em>(optional — shown in the box or beside the question)</em>
        <input className="lfm-input" value={x.hint || ''} maxLength={120} onChange={(e) => setX({ ...x, hint: e.target.value })} />
      </label>
      <div className="lfm-editor-foot">
        <label className="lfm-check"><input type="checkbox" checked={x.required} onChange={(e) => setX({ ...x, required: e.target.checked })} /> Required</label>
        <span className="lfm-grow" />
        <button type="button" className="lfm-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="lfm-btn lfm-btn--dark" disabled={!ok}
          onClick={() => onSave({ ...x, label: x.label.trim(), hint: (x.hint || '').trim(), id: x.id || newId(x.label) })}>
          {initial ? 'Done' : 'Add field'}
        </button>
      </div>
    </div>
  )
}

export default function LeadFormsPage({ builtins, canEdit = true, renderPreview = null }) {
  const [saved, setSaved] = useState(null)       // the last saved set-up
  const [cfg, setCfg] = useState(null)           // being edited
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState('setter')
  const [editing, setEditing] = useState(null)   // field id, or 'new'
  const [preview, setPreview] = useState(false)  // the open form drawn as the staff see it

  useEffect(() => {
    let live = true
    adminApi.leadForms()
      .then((c) => { if (live) { const v = { ...EMPTY_LEAD_FORMS, ...c }; setSaved(v); setCfg(v) } })
      .catch((e) => { if (live) setErr(e?.message || 'Could not load the forms') })
    return () => { live = false }
  }, [])
  useEffect(() => { setEditing(null) }, [form])

  const dirty = cfg && saved && !same(cfg, saved)
  const cur = cfg?.[form] || { options: {}, fields: [] }
  const setCur = (next) => { setCfg((c) => ({ ...c, [form]: { ...c[form], ...next } })); setMsg('') }
  const addOpt = (key, o) => {
    const list = cur.options?.[key] || []
    const base = (builtins[form].find((b) => b.optionKey === key)?.options) || []
    if ([...base, ...list].some((y) => String(y).toLowerCase() === o.toLowerCase())) return
    setCur({ options: { ...cur.options, [key]: [...list, o] } })
  }
  const dropOpt = (key, o) => setCur({ options: { ...cur.options, [key]: (cur.options?.[key] || []).filter((y) => y !== o) } })
  const fields = cur.fields || []
  const putField = (x) => {
    const i = fields.findIndex((y) => y.id === x.id)
    setCur({ fields: i < 0 ? [...fields, x] : fields.map((y) => (y.id === x.id ? x : y)) })
    setEditing(null)
  }
  const move = (i, d) => {
    const j = i + d
    if (j < 0 || j >= fields.length) return
    const next = fields.slice(); [next[i], next[j]] = [next[j], next[i]]
    setCur({ fields: next })
  }
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const out = { ...EMPTY_LEAD_FORMS, ...(await adminApi.saveLeadForms(cfg)) }
      setSaved(out); setCfg(out); setLeadFormsCache(out); setMsg('Saved — the forms use it now.')
    } catch (e) { setErr(e?.message === 'admins only' ? 'Only an admin can change the forms.' : (e?.message || 'Could not save')) }
    setBusy(false)
  }

  const counts = useMemo(() => Object.fromEntries(FORMS.map(([k]) => [k,
    (cfg?.[k]?.fields || []).length + Object.values(cfg?.[k]?.options || {}).reduce((n, l) => n + l.length, 0)])), [cfg])

  return (
    <div className="lfm">
      <header className="lfm-head">
        <div>
          <h2>Forms</h2>
          <p>Every question on the setters’ lead form and the health coaches’ 1:1 form. Add options to a list, or add new questions — they show at the end of the form.</p>
        </div>
        <div className="lfm-head-acts">
        <div className="lfm-seg" role="tablist" aria-label="Which form">
          {FORMS.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={form === k} className={form === k ? 'is-on' : ''} onClick={() => setForm(k)}>
              {l}{counts[k] ? <b>{counts[k]}</b> : null}
            </button>
          ))}
        </div>
        {/* Preview: the picked form as the setter / coach sees it, unsaved changes included. */}
        {renderPreview && (
          <button type="button" className="lfm-btn lfm-preview-btn" disabled={!cfg} onClick={() => setPreview(true)}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
            Preview
          </button>
        )}
        </div>
      </header>
      {preview && cfg && renderPreview({ form, cfg, dirty: Boolean(dirty), onClose: () => setPreview(false) })}

      {err && <div className="lfm-err">{err}</div>}
      {!cfg && !err && <div className="lfm-empty">Loading…</div>}

      {cfg && (
        <>
          {form === 'coach' && (
            <section className="lfm-card">
              <div className="lfm-card-head"><h3>Course price per level</h3><span>the 1:1 form warns when a paid amount doesn’t match</span></div>
              <div className="lfm-prices">
                {PRICE_LEVELS.map(([k, l]) => (
                  <label key={k} className="lfm-lab">{l}
                    <span className="lfm-price">
                      <i>₹</i>
                      <input className="lfm-input" inputMode="decimal" disabled={!canEdit} placeholder="Not set"
                        value={cfg.prices?.[k] ?? ''}
                        onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ''); setCfg((c) => ({ ...c, prices: { ...(c.prices || {}), [k]: v } })); setMsg('') }} />
                    </span>
                  </label>
                ))}
              </div>
            </section>
          )}
          <section className="lfm-card">
            <div className="lfm-card-head"><h3>Questions on the form</h3><span>{builtins[form].length} built in</span></div>
            <ol className="lfm-list">
              {builtins[form].map((b) => {
                const extra = b.optionKey ? (cur.options?.[b.optionKey] || []) : []
                return (
                  <li key={b.key} className="lfm-row">
                    <div className="lfm-q">
                      <b>{b.label}</b>
                      <span className="lfm-type">{b.type}</span>
                      {b.when && <em className="lfm-when">{b.when}</em>}
                    </div>
                    {(b.options?.length > 0 || b.optionKey) && (
                      <div className="lfm-chips">
                        <Chips base={b.options || []} extra={extra} limit={b.optionKey === 'location' ? 12 : 0}
                          onRemove={canEdit && b.optionKey ? (o) => dropOpt(b.optionKey, o) : null} />
                        {canEdit && b.optionKey && <AddChip onAdd={(o) => addOpt(b.optionKey, o)} />}
                      </div>
                    )}
                    {b.locked && <div className="lfm-lock">{b.locked}</div>}
                  </li>
                )
              })}
            </ol>
          </section>

          <section className="lfm-card">
            <div className="lfm-card-head">
              <h3>Added questions</h3>
              <span>{fields.length ? `${fields.filter((x) => x.active !== false).length} shown on the form` : 'none yet'}</span>
            </div>
            {fields.length === 0 && editing !== 'new' && (
              <div className="lfm-empty">No added questions yet. Use <b>Add question</b> to put a new one at the end of the {form === 'setter' ? 'setter lead form' : '1:1 form'}.</div>
            )}
            <ol className="lfm-list">
              {fields.map((x, i) => (editing === x.id ? (
                <li key={x.id} className="lfm-row"><FieldEditor initial={x} onSave={putField} onCancel={() => setEditing(null)} /></li>
              ) : (
                <li key={x.id} className={`lfm-row ${x.active === false ? 'is-off' : ''}`}>
                  <div className="lfm-q">
                    <b>{x.label}{x.required ? ' *' : ''}</b>
                    <span className="lfm-type">{typeLabel[x.type] || x.type}</span>
                    {x.active === false && <em className="lfm-when">Hidden from the form</em>}
                    {canEdit && (
                      <span className="lfm-actions">
                        <button type="button" className="lfm-icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">↑</button>
                        <button type="button" className="lfm-icon" onClick={() => move(i, 1)} disabled={i === fields.length - 1} aria-label="Move down">↓</button>
                        <button type="button" className="lfm-btn lfm-btn--sm" onClick={() => setCur({ fields: fields.map((y) => (y.id === x.id ? { ...y, active: y.active === false } : y)) })}>
                          {x.active === false ? 'Show' : 'Hide'}
                        </button>
                        <button type="button" className="lfm-btn lfm-btn--sm" onClick={() => setEditing(x.id)}>Edit</button>
                        <button type="button" className="lfm-btn lfm-btn--sm lfm-btn--danger"
                          onClick={() => { if (window.confirm(`Delete “${x.label}”? Answers already saved stay on the leads but won’t show on the form.`)) setCur({ fields: fields.filter((y) => y.id !== x.id) }) }}>Delete</button>
                      </span>
                    )}
                  </div>
                  {x.options?.length > 0 && <div className="lfm-chips"><Chips extra={x.options} /></div>}
                  {x.hint && <div className="lfm-hint">Hint: {x.hint}</div>}
                </li>
              )))}
              {editing === 'new' && <li className="lfm-row"><FieldEditor onSave={putField} onCancel={() => setEditing(null)} /></li>}
            </ol>
            {canEdit && editing !== 'new' && (
              <button type="button" className="lfm-btn lfm-add" onClick={() => setEditing('new')}>+ Add question</button>
            )}
          </section>
        </>
      )}

      {canEdit && cfg && (dirty || msg) && (
        <div className={`lfm-bar ${dirty ? '' : 'is-done'}`}>
          <span>{dirty ? 'You have changes that aren’t saved yet.' : msg}</span>
          {dirty && (
            <>
              <button type="button" className="lfm-btn" disabled={busy} onClick={() => { setCfg(saved); setEditing(null) }}>Discard</button>
              <button type="button" className="lfm-btn lfm-btn--primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
