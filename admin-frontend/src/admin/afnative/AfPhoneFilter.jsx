import { useState } from 'react'
import PhoneFilterDrawer from '../PhoneFilterDrawer.jsx'

/* A page's phone filter (the user's call, 2026-12-03): every filter in one bottom sheet with
   Apply and Clear all — nothing changes until Apply — and an × beside Filter while any filter
   is in use. On a phone the Ad Farmer shell's own row shows Filter / ×; these buttons are the
   ones it presses (hidden there). Not drawn on a desktop, where the page's controls show.
     topics  — PhoneFilterDrawer topics (each bound to the page's own state)
     onApply — receives { [topic.id]: value }
     active  — a filter differs from its default → the × shows
     onClear — set every filter back to its default */
export const onOff = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]
export const yes = (v) => (v ? 'on' : 'off')

export default function AfPhoneFilter({ topics, onApply, active, onClear }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="afn-mobfilter">
      <button type="button" className={`sd-mobfilter-btn ${open ? 'is-on' : ''}`} onClick={() => setOpen(true)}>Filter</button>
      {active && <button type="button" className="al-clearbtn sd-mobclear" aria-label="Clear filters" title="Clear filters" onClick={onClear}>×</button>}
      <PhoneFilterDrawer open={open} topics={topics} onApply={onApply} onClose={() => setOpen(false)} />
    </div>
  )
}
