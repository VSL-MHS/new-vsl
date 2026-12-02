// appConfirm — the app's own "Are you sure?" card, in place of the browser's
// confirm() box (which sits at the top of the window in the browser's look).
//
//   if (!(await appConfirm({ title, message, okLabel, tone: 'danger' }))) return
//
// Resolves true for OK, false for Cancel / × / Esc / a tap outside. The card is
// centred on the page, above every dialog (z-index over .adm-overlay), and is
// drawn into its own root so it can be called from anywhere — no provider.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

function ConfirmCard({ title, message, okLabel, cancelLabel, tone, onDone, field }) {
  const okRef = useRef(null)
  const inRef = useRef(null)
  const [text, setText] = useState('')
  useEffect(() => {
    ;(inRef.current || okRef.current)?.focus()
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); onDone(false) } }
    document.addEventListener('keydown', k, true)
    return () => document.removeEventListener('keydown', k, true)
  }, [onDone])
  return (
    <div className="acf-back" onMouseDown={() => onDone(false)}>
      <div className={`acf acf--${tone}`} role="alertdialog" aria-modal="true" aria-labelledby="acf-title" aria-describedby="acf-msg"
        onMouseDown={(e) => e.stopPropagation()}>
        <span className="acf-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3.5 2.8 19.5h18.4L12 3.5z" /><path d="M12 10v4" /><path d="M12 17h.01" />
          </svg>
        </span>
        <h2 id="acf-title" className="acf-title">{title}</h2>
        <p id="acf-msg" className="acf-msg">{message}</p>
        {field && (
          <textarea ref={inRef} className="acf-input" rows={3} maxLength={500} value={text}
            placeholder={field.placeholder || ''} onChange={(e) => setText(e.target.value)} />
        )}
        <div className="acf-foot">
          <button type="button" className="acf-btn acf-btn--ghost" onClick={() => onDone(false)}>{cancelLabel}</button>
          <button type="button" ref={okRef} className="acf-btn acf-btn--ok" onClick={() => onDone(field ? text.trim() : true)}
            disabled={!!field?.required && !text.trim()}>{okLabel}</button>
        </div>
      </div>
    </div>
  )
}

export function appConfirm({ title = 'Are you sure?', message = '', okLabel = 'OK', cancelLabel = 'Cancel', tone = 'default' } = {}) {
  return new Promise((resolve) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      // Unmount after this event finishes, so React isn't torn down mid-handler.
      setTimeout(() => { root.unmount(); host.remove() }, 0)
      resolve(v)
    }
    root.render(<ConfirmCard title={title} message={message} okLabel={okLabel} cancelLabel={cancelLabel} tone={tone} onDone={done} />)
  })
}

// appAsk — the same card with a text box. Resolves the typed text ('' allowed
// unless `required`), or null for Cancel / × / Esc.
export function appAsk({ title = '', message = '', okLabel = 'Send', cancelLabel = 'Cancel', placeholder = '', required = false } = {}) {
  return new Promise((resolve) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      setTimeout(() => { root.unmount(); host.remove() }, 0)
      resolve(v === false ? null : v)
    }
    root.render(<ConfirmCard title={title} message={message} okLabel={okLabel} cancelLabel={cancelLabel} tone="default"
      field={{ placeholder, required }} onDone={done} />)
  })
}
