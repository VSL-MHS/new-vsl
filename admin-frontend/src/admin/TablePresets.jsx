// Table views ("presets") for a table — the Marketing Board's row (the user's call, 2026-11-30:
// "i need a same like filter option in this appointment fixed page"): preset tabs on the left,
// Edit columns / Save a preset / Delete preset / Export CSV on the right. Each preset is a list of
// columns; Edit columns changes the one picked, Save a preset adds your own, Delete preset hides
// one. Kept in this browser (localStorage), like the Marketing Board's.
//
//   const tp = useTablePresets({ storageKey, columns: [{ key, label, group }], presets: { Name: [keys] }, fixed: ['name'] })
//   <TablePresetsBar tp={tp} onExport={…} exporting={…} />   …   tp.shown = the columns to draw, in order
import { useState } from 'react'
import { createPortal } from 'react-dom'
import './table-presets.css'

const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return null } }
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { return false } }

// `presetMeta` (optional): extra settings per built-in preset, e.g. { Sales: { basis: 'conv' } }. A saved
// preset keeps the one picked in its Save dialog (`metaField` = { key, label, options:[{value,label}] }).
export function useTablePresets({ storageKey, columns, presets, fixed = [], presetMeta = {}, metaField = null }) {
  const known = new Set(columns.map((c) => c.key))
  const builtIns = Object.keys(presets)
  const clean = (list) => (Array.isArray(list) ? list.filter((k) => known.has(k) && !fixed.includes(k)) : [])
  const [view, setViewRaw] = useState(() => {
    const v = readJson(`${storageKey}.view`) || {}
    const cols = {}
    Object.entries(v.columns || {}).forEach(([id, list]) => { const c = clean(list); if (c.length) cols[id] = c })
    const custom = (Array.isArray(v.custom) ? v.custom : [])
      .filter((p) => typeof p?.id === 'string' && typeof p?.name === 'string')
      .map((p) => ({ id: p.id, name: p.name.slice(0, 40), columns: clean(p.columns), meta: p.meta && typeof p.meta === 'object' ? p.meta : {} }))
      .filter((p) => p.columns.length)
    const hidden = (Array.isArray(v.hidden) ? v.hidden : []).filter((k) => builtIns.includes(k))
    return { columns: cols, custom, hidden }
  })
  const [pick, setPickRaw] = useState(() => readJson(`${storageKey}.preset`) || builtIns[0])
  const [modal, setModal] = useState(null) // { kind: 'columns', create } | { kind: 'delete' }
  const [notice, setNotice] = useState('')
  const say = (t) => { setNotice(t); setTimeout(() => setNotice((n) => (n === t ? '' : n)), 4000) }

  const items = [
    ...builtIns.filter((k) => !view.hidden.includes(k)).map((k) => ({ id: k, name: k })),
    ...view.custom.map((p) => ({ id: p.id, name: p.name })),
  ]
  const current = items.some((i) => i.id === pick) ? pick : items[0]?.id
  const currentName = items.find((i) => i.id === current)?.name || ''
  const defaultsOf = (id) => presets[id] || view.custom.find((p) => p.id === id)?.columns || presets[builtIns[0]]
  const keysOf = (id) => view.columns[id] || defaultsOf(id)
  // Fixed columns first, then the picked ones IN THE ORDER SAVED (the user arranges them, 2026-11-30).
  const order = (keys) => [...fixed, ...keys.filter((k) => !fixed.includes(k))]
  const shown = order(current ? keysOf(current) : []).map((k) => columns.find((c) => c.key === k))
  const meta = presetMeta[current] || view.custom.find((p) => p.id === current)?.meta || presetMeta[builtIns[0]] || {}

  const setPick = (id) => { setPickRaw(id); writeJson(`${storageKey}.preset`, id) }
  const setView = (next) => {
    setViewRaw(next)
    if (!writeJson(`${storageKey}.view`, next)) say('This browser could not save the view. It still shows on screen.')
  }
  // `keys` = the ticked columns in the order the user arranged them.
  const saveColumns = (keys, name, newMeta) => {
    if (!keys.length) return 'Pick at least one column.'
    if (modal?.create) {
      const nm = name.trim()
      if (!nm || items.some((i) => i.name.toLowerCase() === nm.toLowerCase())) return 'Enter a name no other preset has.'
      const id = `saved-${Date.now()}`
      setView({ ...view, custom: [...view.custom, { id, name: nm, columns: keys, meta: { ...meta, ...(newMeta || {}) } }] })
      setPick(id)
      say(`The “${nm}” preset was saved.`)
    } else {
      setView({ ...view, columns: { ...view.columns, [current]: keys } })
      say('Your columns were saved.')
    }
    setModal(null)
    return ''
  }
  const deleteCurrent = () => {
    const { [current]: _gone, ...restCols } = view.columns
    setView({
      columns: restCols,
      custom: view.custom.filter((p) => p.id !== current),
      hidden: builtIns.includes(current) ? [...new Set([...view.hidden, current])] : view.hidden,
    })
    setPick(items.find((i) => i.id !== current)?.id || builtIns[0])
    setModal(null)
    say(`The “${currentName}” preset was deleted.`)
  }

  const dialog = modal?.kind === 'columns'
    ? <ColumnsDialog create={modal.create} columns={columns.filter((c) => !fixed.includes(c.key))}
        fixedLabels={columns.filter((c) => fixed.includes(c.key)).map((c) => c.label)}
        current={keysOf(current)} defaults={defaultsOf(current)} metaField={metaField} meta={meta}
        onClose={() => setModal(null)} onSave={saveColumns} />
    : modal?.kind === 'delete'
      ? <DeleteDialog name={currentName} onClose={() => setModal(null)} onConfirm={deleteCurrent} />
      : null

  return { items, current, currentName, shown, meta, setPick, setModal, notice, dialog }
}

const Icon = ({ d }) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)

// The preset tabs (+ the notice line and the open dialog). Place where the view is picked.
export function TablePresetTabs({ tp }) {
  return (
    <>
      <div className="trp-seg tpr-tabs" role="tablist" aria-label="Table views">
        {tp.items.map((i) => (
          <button key={i.id} type="button" role="tab" aria-selected={tp.current === i.id}
            className={`trp-seg-btn ${tp.current === i.id ? 'is-on' : ''}`} onClick={() => tp.setPick(i.id)}>
            {i.name}
          </button>
        ))}
      </div>
      {tp.notice && <span className="tpr-notice" role="status">{tp.notice}</span>}
      {tp.dialog}
    </>
  )
}

// Edit columns / Save a preset / Delete preset (+ Export CSV when given).
export function TablePresetTools({ tp, onExport = null, exporting = false, exportDisabled = false }) {
  return (
    <div className="tpr-tools">
      <button type="button" className="tpr-btn" onClick={() => tp.setModal({ kind: 'columns', create: false })}>
        <Icon d={<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></>} /> Edit columns
      </button>
      <button type="button" className="tpr-btn" onClick={() => tp.setModal({ kind: 'columns', create: true })}>
        <Icon d={<path d="M12 5v14M5 12h14" />} /> Save a preset
      </button>
      {tp.items.length > 1 && (
        <button type="button" className="tpr-btn tpr-btn--danger" onClick={() => tp.setModal({ kind: 'delete' })}>
          <Icon d={<><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" /></>} /> Delete preset
        </button>
      )}
      {onExport && (
        <button type="button" className="tpr-btn" onClick={onExport} disabled={exporting || exportDisabled}>
          <Icon d={<><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M5 21h14" /></>} /> {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      )}
    </div>
  )
}

// Tabs on the left, tools on the right, in one row (the Marketing Board's layout).
export function TablePresetsBar({ tp, onExport, exporting = false, exportDisabled = false }) {
  return (
    <div className="tpr-bar">
      <div className="tpr-bar__tabs"><TablePresetTabs tp={tp} /></div>
      <TablePresetTools tp={tp} onExport={onExport} exporting={exporting} exportDisabled={exportDisabled} />
    </div>
  )
}

function Shell({ title, onClose, children, foot }) {
  return createPortal(
    <div className="adm-overlay tpr-overlay" onClick={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="tpr-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="tpr-dialog__head">
          <h3>{title}</h3>
          <button type="button" className="tpr-x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="tpr-dialog__body">{children}</div>
        <div className="tpr-dialog__foot">{foot}</div>
      </div>
    </div>,
    document.body,
  )
}

function ColumnsDialog({ create, columns, fixedLabels, current, defaults, onClose, onSave, metaField = null, meta = {} }) {
  // One row per column, in table order: the ticked ones first (as arranged), then the rest.
  // Drag a row (or use ↑ ↓) to move it; the table shows the ticked ones in this order.
  const build = (onKeys) => [
    ...onKeys.filter((k) => columns.some((c) => c.key === k)).map((k) => ({ key: k, on: true })),
    ...columns.filter((c) => !onKeys.includes(c.key)).map((c) => ({ key: c.key, on: false })),
  ]
  const [list, setList] = useState(() => build(current))
  const [name, setName] = useState('')
  const [metaVal, setMetaVal] = useState(() => (metaField ? meta[metaField.key] ?? metaField.options[0]?.value : null))
  const [err, setErr] = useState('')
  const [drag, setDrag] = useState(null) // key being dragged
  const label = (k) => columns.find((c) => c.key === k)?.label || k
  const group = (k) => columns.find((c) => c.key === k)?.group || ''
  const flip = (k) => setList((l) => l.map((r) => (r.key === k ? { ...r, on: !r.on } : r)))
  const move = (from, to) => setList((l) => {
    if (to < 0 || to >= l.length || from === to) return l
    const n = [...l]; const [r] = n.splice(from, 1); n.splice(to, 0, r); return n
  })
  const onCount = list.filter((r) => r.on).length
  return (
    <Shell title={create ? 'Save a preset' : 'Edit columns'} onClose={onClose}
      foot={<>
        <div className="tpr-row">
          <button type="button" className="tpr-btn" onClick={() => setList((l) => l.map((r) => ({ ...r, on: true })))}>Select all</button>
          <button type="button" className="tpr-btn" onClick={() => setList(build(defaults))}>Default columns</button>
        </div>
        <div className="tpr-row">
          <button type="button" className="tpr-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="tpr-btn tpr-btn--primary"
            onClick={() => setErr(onSave(list.filter((r) => r.on).map((r) => r.key), name, metaField ? { [metaField.key]: metaVal } : null) || '')}>
            {create ? 'Save preset' : 'Apply columns'}
          </button>
        </div>
      </>}>
      <p className="tpr-hint">
        Tick the columns you want and drag them (or use ↑ ↓) into the order you want — the table shows them top to bottom, left to right.
        {fixedLabels.length ? ` ${fixedLabels.join(', ')} always stays first.` : ''}
      </p>
      {create && (
        <label className="tpr-name">
          Preset name
          <input maxLength={40} placeholder="e.g. Weekly review" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
      )}
      {create && metaField && (
        <div className="tpr-name">
          {metaField.label}
          <div className="trp-seg tpr-meta" role="radiogroup" aria-label={metaField.label}>
            {metaField.options.map((o) => (
              <button key={o.value} type="button" role="radio" aria-checked={metaVal === o.value}
                className={`trp-seg-btn ${metaVal === o.value ? 'is-on' : ''}`} onClick={() => setMetaVal(o.value)}>{o.label}</button>
            ))}
          </div>
        </div>
      )}
      <div className="tpr-count">{onCount + fixedLabels.length} of {list.length + fixedLabels.length} columns shown</div>
      <ol className="tpr-list">
        {fixedLabels.map((l, fi) => (
          <li key={`fixed-${l}`} className="tpr-item is-on is-fixed">
            <span className="tpr-num">{fi + 1}</span>
            <span className="tpr-grip tpr-grip--off" aria-hidden="true" />
            <input type="checkbox" checked disabled aria-label={l} />
            <span className="tpr-item__name">{l}</span>
            <span className="tpr-item__tag">Always first</span>
          </li>
        ))}
        {list.map((r, i) => {
          const pos = list.slice(0, i + 1).filter((x) => x.on).length + fixedLabels.length
          return (
            <li key={r.key} className={`tpr-item ${r.on ? 'is-on' : ''} ${drag === r.key ? 'is-drag' : ''}`}
              draggable
              onDragStart={(e) => { setDrag(r.key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.key) }}
              onDragOver={(e) => {
                e.preventDefault()
                if (!drag || drag === r.key) return
                move(list.findIndex((x) => x.key === drag), i)
              }}
              onDrop={(e) => e.preventDefault()}
              onDragEnd={() => setDrag(null)}>
              <span className="tpr-num">{r.on ? pos : ''}</span>
              <span className="tpr-grip" title="Drag to move" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
              </span>
              <input type="checkbox" checked={r.on} onChange={() => flip(r.key)} aria-label={label(r.key)} />
              <span className="tpr-item__name" onClick={() => flip(r.key)}>{label(r.key)}</span>
              <span className="tpr-item__tag">{group(r.key)}</span>
              <span className="tpr-arrows">
                <button type="button" aria-label={`Move ${label(r.key)} up`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                <button type="button" aria-label={`Move ${label(r.key)} down`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)}>↓</button>
              </span>
            </li>
          )
        })}
      </ol>
      {err && <p className="tpr-err" role="alert">{err}</p>}
    </Shell>
  )
}

function DeleteDialog({ name, onClose, onConfirm }) {
  return (
    <Shell title="Delete preset" onClose={onClose}
      foot={<>
        <span />
        <div className="tpr-row">
          <button type="button" className="tpr-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="tpr-btn tpr-btn--dangerfill" onClick={onConfirm}>Delete preset</button>
        </div>
      </>}>
      <p className="tpr-hint">Delete the “{name}” preset? Its column choice is removed from this browser. This can’t be undone.</p>
    </Shell>
  )
}
