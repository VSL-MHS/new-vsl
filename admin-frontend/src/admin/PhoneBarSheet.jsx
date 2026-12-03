// Phone bottom bar: 3 pages of the user's choice + More (the user's call, 2026-12-03).
//
// The More sheet opens with a card holding the 3 pages that are on the bottom bar, an Edit
// button at its top right, and every other page under it.
//   • Not editing: tap any page — on the card or below — to open it.
//   • Editing: drag a page (finger or mouse) onto one of the 3 places on the card to put it on
//     the bar — a page dragged off the card swaps with the one it lands on. Phones don't do
//     HTML drag-and-drop on touch, so the drag follows the pointer itself. A tap works too:
//     tap a page, then the place it should go.
// The choice is saved per page on this device (localStorage, by the caller).
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export const PIN_COUNT = 3
const keyOf = (x) => `${x.kind}:${x.sid}`

export function readPins(pageId) {
  try { const v = JSON.parse(localStorage.getItem(`mh-pins:${pageId}`) || 'null'); return Array.isArray(v) ? v : null } catch { return null }
}
export function savePins(pageId, keys) {
  try { localStorage.setItem(`mh-pins:${pageId}`, JSON.stringify(keys)) } catch { /* private mode: this visit only */ }
}
// The 3 bar pages: the saved ones that still exist, then the defaults, then any page.
export function pickPins(pageId, subs, defaults) {
  const pool = subs.filter((x) => x.kind !== 'promo')
  const byKey = new Map(pool.map((x) => [keyOf(x), x]))
  const out = []
  const add = (x) => { if (x && !out.includes(x) && out.length < PIN_COUNT) out.push(x) }
  ;(readPins(pageId) || []).forEach((k) => add(byKey.get(k)))
  defaults.forEach(add)
  pool.forEach(add)
  return out
}

export default function PhoneBarSheet({ label, pinned, others, isOn, icon, onOpen, onPinsChange, onClose }) {
  const [edit, setEdit] = useState(false)
  const [picked, setPicked] = useState(null)        // tap-to-move: the page waiting for a place
  const [drag, setDrag] = useState(null)            // { key, x, y } while a page follows the pointer
  const start = useRef(null)
  const all = [...pinned, ...others]
  const byKey = new Map(all.map((x) => [keyOf(x), x]))

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  useEffect(() => { if (!edit) { setPicked(null); setDrag(null) } }, [edit])

  // Put page `key` in bar place `slot`: from below it replaces that page; from the card the two swap.
  const place = (key, slot) => {
    const keys = pinned.map(keyOf)
    const from = keys.indexOf(key)
    if (from === slot) return
    if (from >= 0) [keys[from], keys[slot]] = [keys[slot], keys[from]]
    else keys[slot] = key
    onPinsChange(keys)
  }

  const down = (x) => (e) => {
    if (!edit) return
    e.preventDefault()
    start.current = { key: keyOf(x), x: e.clientX, y: e.clientY, moved: false }
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* pointer already gone — the drag still works without capture */ }
  }
  const move = (e) => {
    const s = start.current
    if (!s) return
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return
    s.moved = true
    setDrag({ key: s.key, x: e.clientX, y: e.clientY })
  }
  const up = (x) => (e) => {
    const s = start.current
    start.current = null
    if (!edit || !s) return
    setDrag(null)
    if (s.moved) {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-pin-slot]')
      if (el) place(s.key, Number(el.dataset.pinSlot))
      return
    }
    // a tap: pick a page, then tap a bar place (or the same page again to let go)
    const k = keyOf(x)
    const slot = pinned.findIndex((p) => keyOf(p) === k)
    if (picked && slot >= 0 && picked !== k) { place(picked, slot); setPicked(null); return }
    setPicked(picked === k ? null : k)
  }

  const tile = (x, slot = -1) => {
    const k = keyOf(x)
    const on = isOn(x)
    const cls = ['mh-sheet-opt', on && !edit && 'is-on', edit && 'is-edit', picked === k && 'is-picked',
      drag?.key === k && 'is-dragging', slot >= 0 && 'mh-pin-tile'].filter(Boolean).join(' ')
    return (
      <button key={k} type="button" className={cls} data-pin-slot={slot >= 0 ? slot : undefined}
        aria-current={on && !edit ? 'page' : undefined}
        onClick={() => { if (!edit) { onClose(); onOpen(x) } }}
        onPointerDown={down(x)} onPointerMove={move} onPointerUp={up(x)}
        onPointerCancel={() => { start.current = null; setDrag(null) }}>
        <span className="mh-sheet-ico">{icon(x)}</span>
        <span className="mh-sheet-lab">{x.slabel}</span>
        {edit && <span className="mh-pin-grip" aria-hidden="true">⋮⋮</span>}
        {on && !edit && <span className="mh-sheet-dot" aria-hidden="true" />}
      </button>
    )
  }

  const ghost = drag && byKey.get(drag.key)
  return createPortal((
    <>
      <div className="mh-sheet-back" onClick={onClose} />
      <div className={`mh-sheet${edit ? ' is-editing' : ''}`} role="dialog" aria-modal="true" aria-label={`More ${label} pages`}>
        <div className="mh-sheet-head">
          <b>More pages</b>
          <button type="button" className="mh-sheet-close" onClick={onClose}>Close</button>
        </div>
        <section className="mh-pin-card" aria-label="On the bottom bar">
          <div className="mh-pin-head">
            <span>On the bottom bar</span>
            <button type="button" className={`mh-pin-edit${edit ? ' is-on' : ''}`} onClick={() => setEdit((v) => !v)}>
              {edit ? 'Done' : 'Edit'}
            </button>
          </div>
          {edit && <p className="mh-pin-tip">{picked ? 'Now tap the place on the bar for it.' : 'Drag a page onto a place here — or tap a page, then a place.'}</p>}
          <div className="mh-sheet-list mh-pin-list">{pinned.map((x, i) => tile(x, i))}</div>
        </section>
        {others.length > 0 && (
          <>
            <div className="mh-pin-sub">All other pages</div>
            <div className="mh-sheet-list">{others.map((x) => tile(x))}</div>
          </>
        )}
      </div>
      {ghost && (
        <div className="mh-pin-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          <span className="mh-sheet-ico">{icon(ghost)}</span>
          <span className="mh-sheet-lab">{ghost.slabel}</span>
        </div>
      )}
    </>
  ), document.body)
}
