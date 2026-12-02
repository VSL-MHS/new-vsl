import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/* ==========================================================================
   <Select> — the app's own drop-down, in place of the browser's <select>.

   On a phone the browser's <select> opens the operating system's picker (a dark sheet with round
   radio buttons) that looks like nothing else in the app, and on a desktop it is the plain grey
   box. This is a drop-in for it: it takes the same props and <option> / <optgroup> children and
   calls onChange with { target: { value } }, so a screen changes by one word. The menu is the
   same card the app's other drop-downs use, anchored under the button, and it closes when you
   tap anywhere else, press Escape, scroll the page, or pick something.

   A multiple / sized <select> is a list box, not a drop-down, and is left as the browser's own.
   ========================================================================== */

const textOf = (node) =>
  React.Children.toArray(node)
    .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : c && c.props ? textOf(c.props.children) : ''))
    .join('')

function collect(children, out, group) {
  React.Children.forEach(children, (ch) => {
    if (!ch || ch === true || typeof ch !== 'object') return
    if (ch.type === 'option') {
      const label = textOf(ch.props.children)
      out.push({
        value: ch.props.value !== undefined ? String(ch.props.value) : label,
        label,
        disabled: !!ch.props.disabled,
        group,
      })
    } else if (ch.type === 'optgroup') {
      collect(ch.props.children, out, ch.props.label)
    } else if (ch.props && ch.props.children) {
      collect(ch.props.children, out, group)
    }
  })
}

export default function Select(props) {
  const {
    value, onChange, children, className = '', style, disabled, title, id, name, multiple, size,
    'aria-label': ariaLabel, autoFocus, required, onBlur, onFocus, ...rest
  } = props
  const btn = useRef(null)
  const menu = useRef(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)

  // A list box stays native.
  if (multiple || (size && Number(size) > 1)) return <select {...props} />

  const opts = []
  collect(children, opts, '')
  const cur = String(value === undefined || value === null ? '' : value)
  const picked = opts.find((o) => o.value === cur)
  const shown = picked ? picked.label : ''

  const place = () => {
    const el = btn.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const below = vh - r.bottom - 12
    const above = r.top - 12
    const up = below < 190 && above > below
    const width = Math.min(Math.max(r.width, 220), vw - 24)
    const left = Math.max(12, Math.min(r.left, vw - width - 12))
    const maxH = Math.max(140, Math.min(340, up ? above : below))
    setPos({ left, width, maxH, ...(up ? { bottom: vh - r.top + 6 } : { top: r.bottom + 6 }) })
  }

  const close = () => setOpen(false)
  const toggle = () => {
    if (disabled) return
    if (open) return close()
    place()
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return undefined
    const away = (e) => {
      const path = e.composedPath ? e.composedPath() : []
      if (menu.current && path.includes(menu.current)) return
      if (btn.current && path.includes(btn.current)) return
      close()
    }
    const scroll = (e) => {
      const path = e.composedPath ? e.composedPath() : []
      if (menu.current && path.includes(menu.current)) return
      close()
    }
    const esc = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', esc)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  // Bring the chosen row into view when the menu opens.
  useLayoutEffect(() => {
    if (open && menu.current) {
      const on = menu.current.querySelector('.is-on')
      if (on) menu.current.scrollTop = Math.max(0, on.offsetTop - menu.current.clientHeight / 2 + on.offsetHeight / 2)
    }
  }, [open, pos])

  const choose = (v) => {
    close()
    btn.current?.focus()
    if (v !== cur && onChange) onChange({ target: { value: v, name }, currentTarget: { value: v, name } })
  }

  const root = btn.current ? btn.current.getRootNode() : null
  const host = root && root.nodeType === 11 /* shadow root */ ? root : document.body

  let lastGroup = ''
  const items = opts.map((o, i) => {
    const head = o.group && o.group !== lastGroup ? <li key={`g${i}`} className="uisel__group" role="presentation">{o.group}</li> : null
    lastGroup = o.group
    return (
      <React.Fragment key={`${o.value}-${i}`}>
        {head}
        <li role="option" aria-selected={o.value === cur}>
          <button type="button" className={`uisel__opt${o.value === cur ? ' is-on' : ''}`} disabled={o.disabled}
            onClick={() => choose(o.value)}>
            <span className="uisel__lab">{o.label || ' '}</span>
            {o.value === cur && (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
            )}
          </button>
        </li>
      </React.Fragment>
    )
  })

  return (
    <>
      <button ref={btn} type="button" id={id} className={`uisel__btn ${className}`.trim()} style={style} title={title}
        disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
        autoFocus={autoFocus} onClick={toggle} onBlur={onBlur} onFocus={onFocus} data-name={name} data-required={required ? '' : undefined}>
        <span className="uisel__txt">{shown || ' '}</span>
        <svg className="uisel__chev" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {open && pos && createPortal(
        <ul ref={menu} className="uisel__menu" role="listbox"
          style={{ left: pos.left, width: pos.width, maxHeight: pos.maxH, top: pos.top, bottom: pos.bottom }}>
          {items}
        </ul>,
        host,
      )}
    </>
  )
}
