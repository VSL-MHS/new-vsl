import { useEffect, useState } from 'react'
import { adminApi } from './adminApi.js'
import './lead-forms.css'

/* Settings → Forms (the user's call, 2026-11-23): the extra options and the
   admin-added fields for the setter lead form and the coach 1:1 form.

   The set-up is read once and shared by every open form; saving it on the
   Settings page updates them all straight away (setLeadFormsCache). Answers to
   added fields are saved on the lead as hc_data.form_extra.setter / .coach. */

export const EMPTY_LEAD_FORMS = { setter: { options: {}, fields: [] }, coach: { options: {}, fields: [] }, prices: {} }
// Course price per 1:1 level (Settings → Forms → Health coach, 2026-11-23).
export const PRICE_LEVELS = [['level 1', 'L1'], ['level 2', 'L2'], ['level 1 & 2', 'L1 & L2']]
export const FIELD_TYPES = [
  ['text', 'Short text'], ['textarea', 'Long text'], ['number', 'Number'],
  ['dropdown', 'Dropdown'], ['pills', 'Buttons (pick one)'], ['yesno', 'Yes / No'], ['date', 'Date'],
]

let cache = null
let loading = null
const subs = new Set()
export function setLeadFormsCache(cfg) {
  cache = { ...EMPTY_LEAD_FORMS, ...(cfg || {}) }
  subs.forEach((fn) => fn(cache))
}
function load() {
  if (!loading) {
    loading = adminApi.leadForms()
      .then((cfg) => setLeadFormsCache(cfg))
      .catch(() => { loading = null })   // try again next time a form opens
  }
  return loading
}
export function useLeadForms() {
  const [cfg, setCfg] = useState(cache || EMPTY_LEAD_FORMS)
  useEffect(() => {
    subs.add(setCfg)
    if (cache) setCfg(cache); else load()
    return () => { subs.delete(setCfg) }
  }, [])
  return cfg
}

// A built-in list plus the options an admin added (never twice).
export const withExtra = (base, extra) => {
  const seen = new Set(base.map((x) => String(x).toLowerCase()))
  return [...base, ...(extra || []).filter((x) => !seen.has(String(x).toLowerCase()))]
}
export const liveFields = (form) => (form?.fields || []).filter((f) => f.active !== false)
// The first required added field with no answer, or null.
export const missingRequired = (fields, values) =>
  fields.find((f) => f.required && !String(values?.[f.id] ?? '').trim()) || null

// The admin-added fields of one form. `Pick` is the form's own one-tap buttons
// component and `Select` its dropdown, so the added fields look like the rest of
// that form. `wrap(field, control)` puts each in the form's own field box.
export function ExtraFields({ fields, values, onChange, Pick, Select, wrap, inputClass = 'reg-input' }) {
  const v = (id) => values?.[id] ?? ''
  const set = (id) => (x) => onChange({ ...(values || {}), [id]: x })
  return fields.map((f) => {
    let control
    if (f.type === 'textarea') control = <textarea className={inputClass} rows={2} value={v(f.id)} placeholder={f.hint || ''} onChange={(e) => set(f.id)(e.target.value)} />
    else if (f.type === 'number') control = <input className={inputClass} inputMode="decimal" value={v(f.id)} placeholder={f.hint || ''} onChange={(e) => set(f.id)(e.target.value.replace(/[^\d.-]/g, ''))} />
    else if (f.type === 'date') control = <input className={inputClass} type="date" value={v(f.id)} onChange={(e) => set(f.id)(e.target.value)} />
    else if (f.type === 'dropdown') control = <Select value={v(f.id)} onChange={set(f.id)} options={[{ value: '', label: '— select —' }, ...f.options.map((o) => ({ value: o, label: o }))]} />
    else if (f.type === 'pills') control = <Pick value={v(f.id)} onChange={set(f.id)} options={f.options} />
    else if (f.type === 'yesno') control = <Pick value={v(f.id)} onChange={set(f.id)} options={['Yes', 'No']} />
    else control = <input className={inputClass} value={v(f.id)} placeholder={f.hint || ''} onChange={(e) => set(f.id)(e.target.value)} />
    return wrap(f, control)
  })
}
