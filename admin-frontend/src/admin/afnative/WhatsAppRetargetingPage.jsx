import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { adminApi } from '../adminApi.js'
import { Dropdown } from '../Admin.jsx' // the app's own on-theme dropdown (menu portaled to <body>, so it isn't zoomed with the board)
import { NAV } from '../adfarmer/nav.jsx'
import './afnative.css'
import './waretarget.css'

/* Marketing → WhatsApp Retargeting (the user's call, 2026-11-27).
   BOARDS: the page opens on a list of named boards; "+ Add board" makes a new one. Each board is a flow:
   a START card is a lead status (DNP, Cancelled, …) plus the template it gets; each reply button of a
   template has a port, and a wire from that port to a MESSAGE card says "when the lead taps this button,
   send that template next".
   CLASHES: a lead can only follow one path, so before a change that would fight wiring already built
   (the same status starting two boards, or the same template button going to two different messages)
   the page stops and says so; the user can cancel or go ahead.

   BACK END (2026-11-27, admin-backend lib/wa-retarget.js): boards are saved on the server; templates come
   from DoubleTick (the samples below only show until it answers); when a setter saves DNP / Call back /
   Appointment fixed / Rescheduled / Cancelled, or a coach marks No show, the server sends that status's start
   template at once — but only where WA_RETARGET_SEND=true; elsewhere it logs a dry run (Recent sends).
   The reply side (a tapped button → next template / notify the setter) is not built yet. */

const STATUSES = [
  { id: 'dnp', label: 'DNP' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'callback', label: 'Call back' },
  { id: 'appt_fixed', label: 'Appointment fixed' },
  { id: 'rescheduled', label: 'Rescheduled' },
  { id: 'no_show', label: 'No show' },
  // The coach's 1:1 outcome after "Showed up" (2026-11-28).
  { id: 'hc_followup', label: 'Coach: Follow up' },
  { id: 'hc_paid', label: 'Coach: Paid' },
  { id: 'hc_not_paid', label: 'Coach: Not paid' },
]
const statusLabel = (id) => STATUSES.find((s) => s.id === id)?.label || id
// A start card's statuses (2026-11-28: tick several — the same flow for two or more statuses).
// Older cards only have `status`; the server keeps `status` = the first one (lib/wa-retarget.js startStatuses).
const startStatuses = (c) => (Array.isArray(c?.statuses) && c.statuses.length ? c.statuses : c?.status ? [c.status] : [])
const statusesLabel = (c) => startStatuses(c).map(statusLabel).join(', ')

// "Send" interval on start and message cards (the user's call, 2026-11-27), in minutes — the server
// (lib/wa-retarget.js DELAYS) accepts exactly these. Notify setter cards have none: they fire at once.
const DELAYS = [
  { v: 0, label: 'Immediately' },
  { v: 60, label: 'After 1 hour' },
  { v: 180, label: 'After 3 hours' },
  { v: 300, label: 'After 5 hours' },
  { v: 420, label: 'After 7 hours' },
  { v: 720, label: 'After 12 hours' },
  { v: 1440, label: 'After 1 day' },
  { v: 2880, label: 'After 2 days' },
  { v: 4320, label: 'After 3 days' },
  { v: 10080, label: 'After 7 days' },
]

// Sample templates — shown only until DoubleTick's real approved templates load (or if it can't be reached).
const SAMPLE_TEMPLATES = [
  { name: 'dnp_we_tried_calling', body: 'Hi {{name}}, we tried calling you about your health consultation but couldn’t reach you. When is a good time to call?', buttons: ['Call me now', 'Call me later'] },
  { name: 'callback_pick_time', body: 'Hi {{name}}, sure — we will call you back. Which time suits you?', buttons: ['Morning', 'Evening'] },
  { name: 'appointment_reminder', body: 'Hi {{name}}, your consultation is on {{date}} at {{time}}. Will you be able to join?', buttons: ['Yes, I will join', 'Reschedule'] },
  { name: 'rescheduled_confirm', body: 'Hi {{name}}, your consultation has moved to {{date}} at {{time}}. Does this work for you?', buttons: ['Confirm', 'Change time'] },
  { name: 'no_show_rebook', body: 'Hi {{name}}, we missed you at your consultation today. Would you like a new slot?', buttons: ['Book a new slot', 'Not now'] },
  { name: 'cancelled_win_back', body: 'Hi {{name}}, your consultation was cancelled. Would you like to book it again?', buttons: ['Book again', 'Not interested'] },
  { name: 'offer_199_consult', body: 'Get a 1:1 consultation with our doctor for just ₹199. Tap below to book.', buttons: ['Book for ₹199', 'Talk to us'] },
  { name: 'reminder_next_day', body: 'Hi {{name}}, we are still holding a slot for you. Shall we book it?', buttons: ['Book now', 'Stop messages'] },
  { name: 'slot_booking_link', body: 'Here is the link to pick your slot: {{link}}', buttons: [] },
  { name: 'we_will_call_you', body: 'Thank you! Our team will call you shortly.', buttons: [] },
  { name: 'thank_you_close', body: 'Thank you, {{name}}. We will not message you about this again.', buttons: [] },
]
// The list every card picks from. Module-level so the clash text and the cards read one list; the page
// swaps in DoubleTick's templates when they arrive and re-renders.
let TEMPLATES = SAMPLE_TEMPLATES
const templateOf = (name) => TEMPLATES.find((t) => t.name === name) || null

// ---- storage: the server (routes/wa-retarget.js); this browser's copy is only read once, to move it there ----
const KEY = 'wa-retarget.boards.v1'
const OLD_KEY = 'wa-retarget.board.v1' // the single board from the first preview
const VIEW0 = { x: 40, y: 40, z: 1 }
const newId = (p = 'c') => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const makeBoard = (name, from = {}) => ({
  id: newId('b'), name, cards: [], links: [], updatedAt: Date.now(),
  ...from, view: { ...VIEW0, ...from.view },
})
function loadLocalBoards() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (j && Array.isArray(j.boards)) return j.boards.filter((b) => b && Array.isArray(b.cards) && Array.isArray(b.links))
    // First open after boards came in: the board built in the first preview becomes "Board 1".
    const old = JSON.parse(localStorage.getItem(OLD_KEY) || 'null')
    if (old && Array.isArray(old.cards) && old.cards.length) return [makeBoard('Board 1', { cards: old.cards, links: old.links || [], view: old.view })]
  } catch { /* private mode / bad data → start empty */ }
  return []
}

// ---- clashes: two pieces of wiring that would fight over the same lead ------------------------------
// Keys carry everything that makes the clash what it is, so a change that adds a NEW clash (or makes an
// existing one bigger) is caught, while a clash the user already accepted doesn't ask again.
function findClashes(boards) {
  const out = []
  const starts = new Map() // status → boards that start from it
  const routes = new Map() // "template|button" → Map(next template → board names)
  for (const b of boards) {
    const byId = new Map(b.cards.map((c) => [c.id, c]))
    for (const c of b.cards) {
      if (c.kind !== 'start') continue
      for (const st of startStatuses(c)) {
        if (!starts.has(st)) starts.set(st, [])
        starts.get(st).push(b)
      }
    }
    for (const l of b.links) {
      const from = byId.get(l.from)
      const to = byId.get(l.to)
      if (!from?.template || !to?.template) continue
      const k = `${from.template}|${l.btn}`
      if (!routes.has(k)) routes.set(k, new Map())
      const targets = routes.get(k)
      if (!targets.has(to.template)) targets.set(to.template, new Set())
      targets.get(to.template).add(b)
    }
  }
  for (const [status, list] of starts) {
    if (list.length < 2) continue
    out.push({
      key: `status:${status}:${list.map((b) => b.id).sort().join(',')}`,
      boardIds: list.map((b) => b.id),
      text: `“${statusLabel(status)}” starts more than one flow — ${list.map((b) => `“${b.name}”`).join(' and ')}. A lead with this status can only follow one.`,
    })
  }
  for (const [k, targets] of routes) {
    if (targets.size < 2) continue
    const [tpl, btn] = k.split('|')
    const button = templateOf(tpl)?.buttons[Number(btn)] || `button ${Number(btn) + 1}`
    const parts = [...targets].map(([next, bs]) => `“${next}” (${[...bs].map((b) => b.name).join(', ')})`)
    out.push({
      key: `btn:${k}:${[...targets.keys()].sort().join(',')}`,
      boardIds: [...new Set([...targets.values()].flatMap((bs) => [...bs].map((b) => b.id)))],
      text: `In “${tpl}”, tapping “${button}” goes to different messages: ${parts.join(' vs ')}.`,
    })
  }
  return out
}

// ---- small pieces -----------------------------------------------------------------------------------
const clampZ = (z) => Math.min(1.6, Math.max(0.35, z))
const linkKey = (l) => `${l.from}:${l.btn}:${l.to}`
// A reply button may have TWO wires (the user's call, 2026-11-27): one to the next message and one to a
// "Notify setter" card. A new wire replaces only the old one of the same kind.
function withLink(b, from, btn, to) {
  const kindOf = (id) => b.cards.find((c) => c.id === id)?.kind
  const kind = kindOf(to)
  return [...b.links.filter((l) => !(l.from === from && l.btn === btn && kindOf(l.to) === kind)), { from, btn, to }]
}
const NEXT_KINDS = [
  { kind: 'msg', label: 'Message card' },
  { kind: 'notify', label: 'Notify setter card' },
]
const makeNext = (kind, x, y) => (kind === 'notify'
  ? { id: newId(), kind: 'notify', who: 'lead_setter', template: null, x, y }
  : { id: newId(), kind: 'msg', template: null, delay: 0, x, y })
// A soft curve from a button port (right edge) to a card's input (left of its header): the usual S-curve
// to a card on the right; to a card placed underneath it leaves to the right and drops in from above-left.
function wirePath(a, b) {
  const dy = b.y - a.y
  if (dy > 80 && b.x < a.x + 40) {
    const k = dy * 0.45
    return `M ${a.x} ${a.y} C ${a.x + 40} ${a.y + k}, ${b.x - 40} ${b.y - k}, ${b.x} ${b.y}`
  }
  const dx = Math.max(50, Math.abs(b.x - a.x) / 2)
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

// ---- Organize: a left-to-right tree (the user's call, 2026-11-27 — next steps on the RIGHT) ------------
// Each start card (in status order) heads its own tree, trees stacked top → bottom. To the right of a card
// come the cards its buttons wire to — one column per step, every step lined up down the whole board —
// stacked in button order (message before notify for one button), with the card centred beside them. A
// card two flows share sits in the first flow's tree. Cards nothing wires to get trees of their own last.
// `size[id]` = { w, h }, measured from the page, since card heights depend on the template text.
const GAP_X = 110 // between columns (room for the wires)
const GAP_Y = 36 // between cards stacked in one column
const GAP_TREE = 110 // between trees
function layoutBoard(cards, links, size) {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const outOf = new Map()
  const kindRank = (id) => (byId.get(id)?.kind === 'notify' ? 1 : 0)
  links.forEach((l) => { if (byId.has(l.from) && byId.has(l.to)) (outOf.get(l.from) || outOf.set(l.from, []).get(l.from)).push(l) })
  outOf.forEach((list) => list.sort((a, b) => a.btn - b.btn || kindRank(a.to) - kindRank(b.to)))
  const W = (id) => size[id]?.w || 280
  const H = (id) => size[id]?.h || 200

  // The tree: each card hangs under the first card (breadth-first) whose wire reaches it.
  const depth = new Map()
  const kids = new Map()
  const roots = []
  const grow = (list) => list.forEach((root) => {
    if (depth.has(root.id)) return
    roots.push(root.id)
    depth.set(root.id, 0)
    kids.set(root.id, [])
    const queue = [root.id]
    while (queue.length) {
      const id = queue.shift()
      for (const l of outOf.get(id) || []) {
        if (depth.has(l.to)) continue
        depth.set(l.to, depth.get(id) + 1)
        kids.set(l.to, [])
        kids.get(id).push(l.to)
        queue.push(l.to)
      }
    }
  })
  const statusIdx = (c) => Math.min(...startStatuses(c).map((st) => STATUSES.findIndex((s) => s.id === st)), STATUSES.length)
  grow(cards.filter((c) => c.kind === 'start').sort((a, b) => statusIdx(a) - statusIdx(b)))
  const hasIn = new Set(links.map((l) => l.to))
  grow(cards.filter((c) => !depth.has(c.id) && !hasIn.has(c.id))) // loose cards with nothing wired in
  grow(cards.filter((c) => !depth.has(c.id))) // anything left (only reachable through a loop)

  // One x per step across the whole board: each column as wide as its widest card.
  const colW = []
  depth.forEach((d, id) => { colW[d] = Math.max(colW[d] || 0, W(id)) })
  const colX = []
  colW.reduce((x, w, d) => { colX[d] = x; return x + (w || 0) + GAP_X }, 0)

  // Height each subtree needs; a card sits centred beside the stack of cards that follow it.
  const span = new Map()
  const measure = (id) => {
    const ch = kids.get(id) || []
    const inner = ch.reduce((sum, c, i) => sum + measure(c) + (i ? GAP_Y : 0), 0)
    const h = Math.max(H(id), inner)
    span.set(id, h)
    return h
  }
  const pos = {}
  const place = (id, top) => {
    const h = span.get(id)
    pos[id] = { x: colX[depth.get(id)], y: Math.round(top + (h - H(id)) / 2) }
    const ch = kids.get(id) || []
    const inner = ch.reduce((sum, c, i) => sum + span.get(c) + (i ? GAP_Y : 0), 0)
    let y = top + (h - inner) / 2
    ch.forEach((c) => { place(c, y); y += span.get(c) + GAP_Y })
  }
  let top = 0
  roots.forEach((r) => { measure(r); place(r, top); top += span.get(r) + GAP_TREE })
  return pos
}
// The view that shows every rectangle, centred, no bigger than 100%. `top` = the board's own bar, kept clear.
function viewToFit(rects, w, h, top = 0) {
  if (!rects.length) return { ...VIEW0, y: VIEW0.y + top }
  h -= top
  const minX = Math.min(...rects.map((r) => r.x)); const minY = Math.min(...rects.map((r) => r.y))
  const maxX = Math.max(...rects.map((r) => r.x + r.w)); const maxY = Math.max(...rects.map((r) => r.y + r.h))
  const z = clampZ(Math.min(1, (w - 80) / (maxX - minX), (h - 80) / (maxY - minY)))
  return { z, x: (w - (maxX - minX) * z) / 2 - minX * z, y: top + (h - (maxY - minY) * z) / 2 - minY * z }
}
const ease = (t) => 1 - (1 - t) ** 3

function Body({ text }) {
  return text.split(/(\{\{\w+\}\})/).map((part, i) => (/^\{\{\w+\}\}$/.test(part) ? <span key={i} className="wart-var">{part}</span> : part))
}

function Modal({ title, children, onClose }) {
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <div className="wart-modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wart-modal__box">
        <h3 className="afn-h3">{title}</h3>
        {children}
      </div>
    </div>
  )
}

function NewBoardDialog({ names, onCreate, onClose }) {
  const [name, setName] = useState('')
  const clean = name.trim()
  const taken = names.some((n) => n.toLowerCase() === clean.toLowerCase())
  const submit = (e) => { e.preventDefault(); if (clean && !taken) onCreate(clean) }
  return (
    <Modal title="New board" onClose={onClose}>
      <form onSubmit={submit} className="wart-form">
        <label className="wart-label">
          Board name
          <input className="wart-input" autoFocus value={name} maxLength={60} placeholder="e.g. DNP follow-up" onChange={(e) => setName(e.target.value)} />
        </label>
        {taken && <p className="afn-err wart-small">A board with this name already exists.</p>}
        <div className="wart-modal__actions">
          <button type="button" className="afn-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="afn-btn afn-btn--primary" disabled={!clean || taken}>Create board</button>
        </div>
      </form>
    </Modal>
  )
}

function ClashDialog({ clashes, onCancel, onGo }) {
  return (
    <Modal title="This will clash with wiring you already built" onClose={onCancel}>
      <ul className="wart-clashlist">
        {clashes.map((c) => <li key={c.key}>{c.text}</li>)}
      </ul>
      <p className="afn-muted wart-small">If you go ahead, the clash stays marked on the boards until one of them is changed.</p>
      <div className="wart-modal__actions">
        <button type="button" className="afn-btn afn-btn--primary" autoFocus onClick={onCancel}>Cancel</button>
        <button type="button" className="afn-btn" onClick={onGo}>Do it anyway</button>
      </div>
    </Modal>
  )
}

function AddMenu({ usedHere, usedElsewhere, onAdd }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false) }
    const esc = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  const pick = (kind, status) => { onAdd(kind, status); setOpen(false) }
  return (
    <div className="wart-add" ref={box}>
      <button type="button" className="afn-btn afn-btn--primary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>+ Add</button>
      {open && (
        <div className="wart-menu" role="menu">
          <div className="wart-menu__title">Start from a lead status</div>
          {STATUSES.map((s) => {
            const here = usedHere.has(s.id)
            const there = usedElsewhere.get(s.id)
            return (
              <button key={s.id} type="button" role="menuitem" className="wart-menu__item" disabled={here} onClick={() => pick('start', s.id)}>
                {s.label}
                {here ? <span className="wart-menu__tag">on this board</span> : there && <span className="wart-menu__tag wart-menu__tag--warn">in “{there}”</span>}
              </button>
            )
          })}
          <div className="wart-menu__title">Next step</div>
          {NEXT_KINDS.map((n) => (
            <button key={n.kind} type="button" role="menuitem" className="wart-menu__item" onClick={() => pick(n.kind)}>{n.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

// Notify setter: no template, no buttons — it only fires when a reply button is wired to it.
function NotifyBody({ card, wired, onChange }) {
  return (
    <div className="wart-card__body">
      <label className="wart-radio">
        <input type="radio" name={`who-${card.id}`} checked={card.who === 'lead_setter'} onChange={() => onChange(card.id, { who: 'lead_setter' })} />
        <span>Notify the same setter who has this lead</span>
      </label>
      <p className="wart-end">
        {wired
          ? 'The setter is notified at the moment the lead taps a wired button.'
          : 'Not wired yet — drag a reply button here. Nothing is sent until it is wired.'}
      </p>
    </div>
  )
}

const HEAD = { start: 'When lead is', msg: 'Then send', notify: 'Notify setter' }

function Card({ card, usedHere, linkedBtns, wiredIn, dropState, onHeadDown, onPortDown, onChange, onRemove }) {
  const tpl = templateOf(card.template)
  const isStart = card.kind === 'start'
  return (
    <div
      className={`wart-card wart-card--${card.kind}${dropState ? ` is-${dropState}` : ''}`}
      style={{ left: card.x, top: card.y }}
      data-card={card.id}
    >
      {!isStart && <span className="wart-in" data-in={card.id} title="Wire a reply button here" />}
      <div className="wart-card__head" onPointerDown={(e) => onHeadDown(e, card)}>
        <span className="wart-card__kind">{HEAD[card.kind]}</span>
        {isStart && (
          <Dropdown
            className="wart-dd wart-dd--status"
            bounds=".wart-canvas"
            multi
            value={startStatuses(card)}
            // Tick one or more; at least one stays ticked. `status` = the first, for older readers.
            onChange={(v) => { if (v.length) onChange(card.id, { statuses: v, status: v[0] }) }}
            // Statuses another card on this board already starts from are left out.
            options={STATUSES.filter((s) => startStatuses(card).includes(s.id) || !usedHere.has(s.id)).map((s) => ({ value: s.id, label: s.label }))}
          />
        )}
        <button type="button" className="wart-x" title="Remove card" aria-label="Remove card" onClick={() => onRemove(card.id)}>×</button>
      </div>
      {card.kind === 'notify' ? <NotifyBody card={card} wired={wiredIn} onChange={onChange} /> : (
      <div className="wart-card__body">
        <div className="wart-label">
          Send
          <Dropdown
            className="wart-dd"
            bounds=".wart-canvas"
            value={card.delay || 0}
            onChange={(v) => onChange(card.id, { delay: Number(v) })}
            options={DELAYS.map((d) => ({ value: d.v, label: d.label }))}
          />
        </div>
        <div className="wart-label">
          Template
          <Dropdown
            className="wart-dd"
            bounds=".wart-canvas"
            value={card.template || ''}
            onChange={(v) => onChange(card.id, { template: v || null })}
            searchable={TEMPLATES.length > 8}
            options={[
              { value: '', label: 'Choose a template…' },
              ...(card.template && !tpl ? [{ value: card.template, label: `${card.template} (not in DoubleTick)` }] : []),
              ...TEMPLATES.map((t) => ({ value: t.name, label: t.name })),
            ]}
          />
        </div>
        {tpl ? (
          <div className="wart-bubble">
            <p className="wart-bubble__text"><Body text={tpl.body} /></p>
            {tpl.buttons.length ? (
              <div className="wart-btns">
                {tpl.buttons.map((b, i) => (
                  <div key={b} className="wart-btnrow">
                    <span>{b}</span>
                    <span
                      className={`wart-out${linkedBtns.has(i) ? ' is-linked' : ''}`}
                      data-out={`${card.id}:${i}`}
                      title="Drag to the message that should go when this is tapped"
                      onPointerDown={(e) => onPortDown(e, card.id, i)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="wart-end">No reply buttons — the flow ends here.</p>
            )}
          </div>
        ) : (
          <p className="wart-end">Pick the template this {isStart ? 'lead' : 'step'} gets.</p>
        )}
      </div>
      )}
    </div>
  )
}

// ---- Test: send this board's start template to typed numbers, for real -------------------------------
const emptyRow = () => ({ key: newId('r'), name: '', phone: '', setterId: '', hcId: '' })
function TestDialog({ board, saveNow, unsaved, onClose }) {
  const starts = board.cards.filter((c) => c.kind === 'start')
  const [cardId, setCardId] = useState(starts.find((c) => c.template)?.id || starts[0]?.id || '')
  const [rows, setRows] = useState([emptyRow()])
  const [people, setPeople] = useState({ setters: [], coaches: [] })
  const [peopleErr, setPeopleErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [results, setResults] = useState(null)
  // The setter / coach lists come from the database — say so when it can't be reached, never an empty list.
  useEffect(() => {
    adminApi.waPeople()
      .then((r) => { setPeople({ setters: r?.setters || [], coaches: r?.coaches || [] }); setPeopleErr('') })
      .catch((e) => setPeopleErr(e?.message || 'could not load'))
  }, [])
  const card = starts.find((c) => c.id === cardId)
  const set = (key, patch) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const nameOf = (list, id) => list.find((u) => String(u.id) === String(id))?.name || ''
  const ready = card?.template && rows.every((r) => r.name.trim() && /^[6-9]\d{9}$/.test(r.phone.replace(/\D/g, '').slice(-10)))

  const send = async () => {
    setBusy(true); setErr(''); setResults(null)
    try {
      await saveNow() // the server sends from its saved copy of the board
      const r = await adminApi.waTest({
        boardId: board.id,
        cardId,
        people: rows.map((x) => ({
          name: x.name.trim(), phone: x.phone, setterId: x.setterId || null, setterName: nameOf(people.setters, x.setterId),
          hcId: x.hcId || null, hcName: nameOf(people.coaches, x.hcId),
        })),
      })
      setResults(r?.results || [])
    } catch (e) {
      setErr(e.message || 'not sent')
    } finally {
      setBusy(false)
    }
  }

  const setterOpts = [{ value: '', label: peopleErr ? 'Setters not loaded' : 'Pick setter…' }, ...people.setters.map((u) => ({ value: String(u.id), label: u.name }))]
  const coachOpts = [{ value: '', label: peopleErr ? 'Coaches not loaded' : 'Pick health coach…' }, ...people.coaches.map((u) => ({ value: String(u.id), label: u.name }))]
  const RESULT = { sent: 'Sent ✓', failed: 'Failed', skipped: 'Not sent', dry_run: 'Not sent' }
  return (
    <Modal title={`Test “${board.name}”`} onClose={onClose}>
      <div className="wart-test">
        {starts.length ? (
          <div className="wart-label">
            Send this start template
            <Dropdown
              className="wart-dd"
              value={cardId}
              onChange={setCardId}
              options={starts.map((c) => ({ value: c.id, label: `${statusesLabel(c)} → ${c.template || 'no template yet'}` }))}
            />
          </div>
        ) : <p className="afn-err wart-small">Add a start card (+ Add → a lead status) and pick its template first.</p>}

        <div className="wart-test__rows">
          <div className="wart-test__row wart-test__row--head" aria-hidden="true">
            <span>Name</span><span>Phone</span><span>Setter (gets the reply alert)</span><span>Health coach</span><span />
          </div>
          {rows.map((r) => (
            <div key={r.key} className="wart-test__row">
              <input className="wart-input" placeholder="Name" value={r.name} maxLength={60} onChange={(e) => set(r.key, { name: e.target.value })} aria-label="Name" />
              <input className="wart-input" placeholder="10-digit mobile" inputMode="numeric" value={r.phone} maxLength={14}
                onChange={(e) => set(r.key, { phone: e.target.value.replace(/[^\d+ ]/g, '') })} aria-label="Phone number" />
              <Dropdown className="wart-dd" searchable value={r.setterId} onChange={(v) => set(r.key, { setterId: v })} options={setterOpts} />
              <Dropdown className="wart-dd" searchable value={r.hcId} onChange={(v) => set(r.key, { hcId: v })} options={coachOpts} />
              <button type="button" className="wart-x" aria-label="Remove this row" title="Remove this row" disabled={rows.length === 1}
                onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>×</button>
            </div>
          ))}
          {peopleErr && (
            <p className="afn-err wart-small">
              Couldn’t load the setters and coaches — the server can’t reach the database right now ({peopleErr}). Close this and open Test again once it’s back.
            </p>
          )}
          {rows.length < 10 && (
            <button type="button" className="wart-addrow" onClick={() => setRows((list) => [...list, emptyRow()])}>+ Add another lead</button>
          )}
        </div>

        <p className="afn-muted wart-small">
          This sends <b>real WhatsApp messages</b> to these numbers now (even while sending is OFF for real leads).
          For the next 7 days, a button these numbers tap follows the board&rsquo;s wires, and “Notify setter” goes only to the setter picked on that row.
        </p>
        {unsaved && !results && <p className="wart-small wart-unsaved">This board has unsaved changes — Send test saves them first.</p>}
        {err && <p className="afn-err wart-small">{err}</p>}
        {results && (
          <ul className="wart-testres">
            {results.map((x, i) => (
              <li key={i}>
                <span className="afn-mono">{x.phone}</span> — <b className={`wart-res wart-res--${x.result}`}>{RESULT[x.result] || x.result}</b>
                {x.why ? <span className="afn-muted"> · {x.why}</span> : null}
              </li>
            ))}
          </ul>
        )}
        <div className="wart-modal__actions">
          <button type="button" className="afn-btn" onClick={onClose}>{results ? 'Close' : 'Cancel'}</button>
          <button type="button" className="afn-btn afn-btn--primary" disabled={!ready || busy} onClick={send}>
            {busy ? 'Sending…' : `Send test${rows.length > 1 ? ` to ${rows.length}` : ''}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

// ---- one board ----------------------------------------------------------------------------------------
// setBoard: layout only (pan, zoom, moving a card). commit: a change to the flow itself — it is checked for
// clashes with every board first.
function BoardEditor({ board, otherBoards, clashes, setBoard, commit, onBack, onRename, saveNow, dirty, saving, onSave, onToggle }) {
  const [testing, setTesting] = useState(false)
  // Full screen: the board covers the whole window; the expand button (or Esc) brings it back.
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (!full) return undefined
    const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('.wart-modal, .dd-menu')) setFull(false) }
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('keydown', esc); document.body.style.overflow = prev }
  }, [full])
  const { cards, links, view } = board
  const canvasRef = useRef(null)
  const worldRef = useRef(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const boardRef = useRef(board)
  boardRef.current = board
  const [name, setName] = useState(board.name)
  useEffect(() => setName(board.name), [board.name])

  // Port centres in world coordinates, measured from the DOM after each render (card text wraps, so
  // the button rows are not at fixed heights).
  const [ports, setPorts] = useState({})
  const portsSig = useRef('')
  useLayoutEffect(() => {
    const world = worldRef.current
    if (!world) return
    const o = world.getBoundingClientRect()
    const z = viewRef.current.z
    const next = {}
    world.querySelectorAll('[data-out],[data-in]').forEach((el) => {
      const r = el.getBoundingClientRect()
      const key = el.dataset.out ? `out:${el.dataset.out}` : `in:${el.dataset.in}`
      next[key] = { x: Math.round((r.left + r.width / 2 - o.left) / z), y: Math.round((r.top + r.height / 2 - o.top) / z) }
    })
    const sig = JSON.stringify(next)
    if (sig !== portsSig.current) { portsSig.current = sig; setPorts(next) }
  })

  // An open dropdown (the app's Dropdown, its menu drawn over the page) re-places itself on a page scroll.
  // Panning / zooming the board or dragging a card is not a scroll, so tell it: the menu then stays
  // attached under its card's field instead of floating where it was opened.
  useEffect(() => {
    if (document.querySelector('.dd-menu')) window.dispatchEvent(new Event('scroll'))
  }, [view.x, view.y, view.z, cards])

  const toWorld = useCallback((clientX, clientY) => {
    const r = canvasRef.current.getBoundingClientRect()
    const v = viewRef.current
    return { x: (clientX - r.left - v.x) / v.z, y: (clientY - r.top - v.y) / v.z }
  }, [])

  // ---- dragging: pan the canvas, move a card, or pull a wire --------------------------------------
  const dragRef = useRef(null)
  const [dragging, setDragging] = useState(null) // 'pan' | 'card' | 'wire' | null
  const [tip, setTip] = useState(null) // wire end while pulling: { x, y, over, ok }
  const [selLink, setSelLink] = useState(null)
  // A wire let go on empty board: ask which card to make there. { from, btn, x, y } in world coordinates.
  const [dropAsk, setDropAsk] = useState(null)

  const cardUnder = (clientX, clientY) => document.elementFromPoint(clientX, clientY)?.closest?.('[data-card]')?.dataset.card || null
  // Where a wire may land: a message or notify card, never its own card, never a start card.
  const canLand = (fromId, toId) => {
    const to = boardRef.current.cards.find((c) => c.id === toId)
    return Boolean(to && (to.kind === 'msg' || to.kind === 'notify') && to.id !== fromId)
  }

  useEffect(() => {
    if (!dragging) return undefined
    const move = (e) => {
      const d = dragRef.current
      if (d.kind === 'pan') {
        setBoard((b) => ({ ...b, view: { ...b.view, x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy } }))
      } else if (d.kind === 'card') {
        const p = toWorld(e.clientX, e.clientY)
        setBoard((b) => ({ ...b, cards: b.cards.map((c) => (c.id === d.id ? { ...c, x: Math.round(p.x - d.dx), y: Math.round(p.y - d.dy) } : c)) }))
      } else {
        const p = toWorld(e.clientX, e.clientY)
        const over = cardUnder(e.clientX, e.clientY)
        setTip({ ...p, over, ok: over ? canLand(d.from, over) : true })
      }
    }
    const up = (e) => {
      const d = dragRef.current
      if (d.kind === 'wire') {
        const over = cardUnder(e.clientX, e.clientY)
        const onCanvas = canvasRef.current?.contains(document.elementFromPoint(e.clientX, e.clientY))
        if (over && canLand(d.from, over)) {
          commit((b) => ({ ...b, links: withLink(b, d.from, d.btn, over) }))
        } else if (!over && onCanvas) {
          // Dropped on empty board: ask Message or Notify setter, then make it right there, already wired.
          const p = toWorld(e.clientX, e.clientY)
          // sx/sy: where the chooser sits inside the board, kept clear of its edges so it is never cut off.
          const r = canvasRef.current.getBoundingClientRect()
          const sx = Math.max(8, Math.min(e.clientX - r.left + 10, r.width - 210))
          const sy = Math.max(8, Math.min(e.clientY - r.top - 10, r.height - 140))
          setDropAsk({ from: d.from, btn: d.btn, x: Math.round(p.x), y: Math.round(p.y), sx, sy })
        }
      }
      dragRef.current = null
      setDragging(null)
      setTip(null)
    }
    const cancel = () => { dragRef.current = null; setDragging(null); setTip(null) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
    }
  }, [dragging, toWorld]) // eslint-disable-line react-hooks/exhaustive-deps

  const onCanvasDown = (e) => {
    if (e.button !== 0 || e.target.closest('[data-card], .wart-zoom, .wart-wirebtn, .wart-hit, .wart-dropask, .wart-bar')) return
    setSelLink(null)
    setDropAsk(null)
    dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }
    setDragging('pan')
  }
  const onHeadDown = (e, card) => {
    if (e.button !== 0 || e.target.closest('select, button')) return
    e.preventDefault()
    const p = toWorld(e.clientX, e.clientY)
    dragRef.current = { kind: 'card', id: card.id, dx: p.x - card.x, dy: p.y - card.y }
    setDragging('card')
  }
  const onPortDown = (e, from, btn) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = { kind: 'wire', from, btn }
    setTip({ ...toWorld(e.clientX, e.clientY), over: null, ok: true })
    setDragging('wire')
  }

  // ---- cards -----------------------------------------------------------------------------------
  const addCard = (kind, status) => {
    const r = canvasRef.current.getBoundingClientRect()
    const c = toWorld(r.left + r.width / 2, r.top + r.height / 2)
    const n = cards.length % 6
    const x = Math.round(c.x - 140 + n * 24)
    const y = Math.round(c.y - 120 + n * 24)
    const card = kind === 'start' ? { id: newId(), kind, status, statuses: [status], template: null, delay: 0, x, y } : makeNext(kind, x, y)
    commit((b) => ({ ...b, cards: [...b.cards, card] }))
  }
  const finishDrop = (kind) => {
    const { from, btn, x, y } = dropAsk
    const card = makeNext(kind, x + 8, y - 26)
    commit((b) => {
      const nb = { ...b, cards: [...b.cards, card] }
      return { ...nb, links: withLink(nb, from, btn, card.id) }
    })
    setDropAsk(null)
  }
  const changeCard = (id, patch) => commit((b) => ({
    ...b,
    cards: b.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    // A different template has different buttons, so its old wires no longer mean anything.
    links: 'template' in patch ? b.links.filter((l) => l.from !== id) : b.links,
  }))
  const removeCard = (id) => commit((b) => ({ ...b, cards: b.cards.filter((c) => c.id !== id), links: b.links.filter((l) => l.from !== id && l.to !== id) }))
  const removeLink = (key) => { commit((b) => ({ ...b, links: b.links.filter((l) => linkKey(l) !== key) })); setSelLink(null) }

  useEffect(() => {
    if (!selLink) return undefined
    const key = (e) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.target.closest?.('input, select, textarea')) removeLink(selLink)
      if (e.key === 'Escape') setSelLink(null)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [selLink]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dropAsk) return undefined
    const esc = (e) => e.key === 'Escape' && setDropAsk(null)
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [dropAsk])

  // ---- zoom --------------------------------------------------------------------------------------
  const zoomAt = useCallback((factor, cx, cy) => {
    setBoard((b) => {
      const z = clampZ(b.view.z * factor)
      const k = z / b.view.z
      return { ...b, view: { z, x: cx - (cx - b.view.x) * k, y: cy - (cy - b.view.y) * k } }
    })
  }, [setBoard])
  const zoomMid = (factor) => { const r = canvasRef.current.getBoundingClientRect(); zoomAt(factor, r.width / 2, r.height / 2) }
  // Plain wheel / trackpad pans; Ctrl/⌘ + wheel (and pinch) zooms. Native listener: React's is passive.
  useEffect(() => {
    const el = canvasRef.current
    const wheel = (e) => {
      if (e.target.closest?.('select, .wart-bar')) return
      e.preventDefault()
      setDropAsk(null) // the chooser is pinned to the board's corner, not the cards — close it when the view moves
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top)
      } else {
        setBoard((b) => ({ ...b, view: { ...b.view, x: b.view.x - e.deltaX, y: b.view.y - e.deltaY } }))
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoomAt, setBoard])
  const cardSizes = () => {
    const size = {}
    worldRef.current.querySelectorAll('[data-card]').forEach((el) => { size[el.dataset.card] = { w: el.offsetWidth, h: el.offsetHeight } })
    return size
  }
  // Height the bar takes at the top of the board, so Fit / Organize never put a card under it.
  const barSpace = () => (canvasRef.current?.querySelector('.wart-bar')?.offsetHeight || 0) + 8
  const fit = () => {
    const size = cardSizes()
    const r = canvasRef.current.getBoundingClientRect()
    const view0 = viewToFit(cards.filter((c) => size[c.id]).map((c) => ({ x: c.x, y: c.y, ...size[c.id] })), r.width, r.height, barSpace())
    setBoard((b) => ({ ...b, view: view0 }))
  }

  // Organize: work out the tidy layout, then glide the cards (and the view) there over ~0.4 s. Layout only,
  // so it goes through setBoard (no clash check). Each frame re-renders, so the wires follow the cards.
  const glide = useRef(0)
  useEffect(() => () => cancelAnimationFrame(glide.current), [])
  const organize = () => {
    if (!cards.length) return
    const size = cardSizes()
    const pos = layoutBoard(cards, links, size)
    const r = canvasRef.current.getBoundingClientRect()
    const toView = viewToFit(cards.map((c) => ({ ...(pos[c.id] || c), ...(size[c.id] || { w: 280, h: 200 }) })), r.width, r.height, barSpace())
    const from = Object.fromEntries(cards.map((c) => [c.id, { x: c.x, y: c.y }]))
    const fromView = { ...view }
    const t0 = performance.now()
    cancelAnimationFrame(glide.current)
    const step = (now) => {
      const k = ease(Math.min(1, (now - t0) / 400))
      const mix = (a, b) => a + (b - a) * k
      setBoard((b) => ({
        ...b,
        cards: b.cards.map((c) => (pos[c.id] && from[c.id]
          ? { ...c, x: Math.round(mix(from[c.id].x, pos[c.id].x)), y: Math.round(mix(from[c.id].y, pos[c.id].y)) }
          : c)),
        view: { x: mix(fromView.x, toView.x), y: mix(fromView.y, toView.y), z: mix(fromView.z, toView.z) },
      }))
      if (k < 1) glide.current = requestAnimationFrame(step)
    }
    glide.current = requestAnimationFrame(step)
  }

  const saveName = () => {
    const clean = name.trim()
    if (!clean) { setName(board.name); return }
    if (clean !== board.name) onRename(clean)
  }

  // ---- render ------------------------------------------------------------------------------------
  const usedHere = new Set(cards.filter((c) => c.kind === 'start').flatMap(startStatuses))
  const usedElsewhere = new Map()
  otherBoards.forEach((b) => b.cards.forEach((c) => {
    if (c.kind === 'start') startStatuses(c).forEach((st) => { if (!usedElsewhere.has(st)) usedElsewhere.set(st, b.name) })
  }))
  const wired = links.map((l) => ({ l, a: ports[`out:${l.from}:${l.btn}`], b: ports[`in:${l.to}`] })).filter((w) => w.a && w.b)
  const pulling = dragging === 'wire' && dragRef.current ? ports[`out:${dragRef.current.from}:${dragRef.current.btn}`] : null
  const sel = wired.find((w) => linkKey(w.l) === selLink)
  const kindOf = new Map(cards.map((c) => [c.id, c.kind]))
  const count = (k) => cards.filter((c) => c.kind === k).length
  const asking = dropAsk ? ports[`out:${dropAsk.from}:${dropAsk.btn}`] : null

  return (
    <>
      <div
        ref={canvasRef}
        className={`wart-canvas${dragging ? ` is-${dragging}` : ''}${full ? ' is-full' : ''}`}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${22 * view.z}px ${22 * view.z}px` }}
        onPointerDown={onCanvasDown}
      >
        {/* The board's own bar, inside the board (the user's call, 2026-11-27). */}
        <div className="wart-bar">
          <div className="wart-bar__left">
            <button type="button" className="wart-back" onClick={onBack}>← All boards</button>
            <input
              className="wart-name"
              value={name}
              maxLength={60}
              aria-label="Board name"
              title="Click to rename"
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setName(board.name); e.currentTarget.blur() } }}
            />
            <label className={`wart-switch${board.enabled ? ' is-on' : ''}`} title="ON: this board works for real leads. Test leads work either way.">
              <input type="checkbox" role="switch" checked={Boolean(board.enabled)} onChange={(e) => onToggle(e.target.checked)} />
              <span className="wart-switch__track" aria-hidden="true"><span className="wart-switch__dot" /></span>
              <span className="wart-switch__text">{board.enabled ? 'ON — works for real leads' : 'OFF — only Test leads'}</span>
            </label>
          </div>
          <div className="afn-actions wart-bar__right">
            <button
              type="button"
              className="afn-btn wart-expand"
              onClick={() => setFull((v) => !v)}
              aria-label={full ? 'Exit full screen' : 'Full screen'}
              title={full ? 'Exit full screen (Esc)' : 'Full screen'}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {full
                  ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                  : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
              </svg>
            </button>
            <button type="button" className="afn-btn" onClick={() => setTesting(true)} title="Send this board's template to test numbers">Test</button>
            <AddMenu usedHere={usedHere} usedElsewhere={usedElsewhere} onAdd={addCard} />
            {cards.length > 0 && <button type="button" className="afn-btn" onClick={organize} title="Line every card up neatly, step by step">Organize</button>}
            <button type="button" className={`afn-btn${dirty ? ' afn-btn--primary' : ''}`} onClick={onSave} disabled={!dirty || saving}>
              {saving ? 'Saving…' : dirty ? 'Save' : 'Saved ✓'}
            </button>
          </div>
          {clashes.length > 0 && (
            <div className="wart-clashes" role="status">
              <b>⚠ {clashes.length} clash{clashes.length === 1 ? '' : 'es'} with other wiring</b>
              <ul>{clashes.map((c) => <li key={c.key}>{c.text}</li>)}</ul>
            </div>
          )}
        </div>

        <div ref={worldRef} className="wart-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="wart-wires" width="1" height="1" aria-hidden="true">
            {wired.map(({ l, a, b }) => {
              const k = linkKey(l)
              return (
                <g key={k} className={`wart-wire${kindOf.get(l.to) === 'notify' ? ' wart-wire--notify' : ''}${selLink === k ? ' is-sel' : ''}`}>
                  <path className="wart-hit" d={wirePath(a, b)} onPointerDown={(e) => { e.stopPropagation(); setSelLink(k) }} />
                  <path className="wart-line" d={wirePath(a, b)} />
                </g>
              )
            })}
            {pulling && tip && <path className={`wart-line wart-line--temp${tip.ok ? '' : ' is-bad'}`} d={wirePath(pulling, tip)} />}
            {asking && <path className="wart-line wart-line--temp" d={wirePath(asking, dropAsk)} />}
          </svg>
          {cards.map((c) => (
            <Card
              key={c.id}
              card={c}
              usedHere={usedHere}
              linkedBtns={new Set(links.filter((l) => l.from === c.id).map((l) => l.btn))}
              wiredIn={links.some((l) => l.to === c.id)}
              dropState={dragging === 'wire' && tip?.over === c.id ? (tip.ok ? 'drop' : 'nodrop') : null}
              onHeadDown={onHeadDown}
              onPortDown={onPortDown}
              onChange={changeCard}
              onRemove={removeCard}
            />
          ))}
          {sel && (
            <button
              type="button"
              className="wart-wirebtn"
              style={{ left: (sel.a.x + sel.b.x) / 2, top: (sel.a.y + sel.b.y) / 2 }}
              title="Remove this wire (Delete)"
              aria-label="Remove this wire"
              onClick={() => removeLink(selLink)}
            >×</button>
          )}
        </div>

        {dropAsk && (
          <div className="wart-dropask" role="menu" style={{ left: dropAsk.sx, top: dropAsk.sy }}>
            <div className="wart-menu__title">Add next step</div>
            {NEXT_KINDS.map((n) => (
              <button key={n.kind} type="button" role="menuitem" className="wart-menu__item" onClick={() => finishDrop(n.kind)}>{n.label}</button>
            ))}
          </div>
        )}

        {!cards.length && (
          <div className="wart-empty">
            <b>This board is empty</b>
            <span>Press <b>+ Add</b> and pick a lead status to start.</span>
          </div>
        )}

        <div className="wart-zoom">
          <button type="button" onClick={() => zoomMid(1 / 1.2)} aria-label="Zoom out">−</button>
          <span>{Math.round(view.z * 100)}%</span>
          <button type="button" onClick={() => zoomMid(1.2)} aria-label="Zoom in">+</button>
          <button type="button" className="wart-zoom__fit" onClick={fit}>Fit</button>
        </div>
      </div>

      {testing && <TestDialog board={board} saveNow={saveNow} unsaved={dirty} onClose={() => setTesting(false)} />}
      <p className="afn-muted wart-foot">
        {count('start')} starting status{count('start') === 1 ? '' : 'es'} · {count('msg')} message card{count('msg') === 1 ? '' : 's'} · {count('notify')} notify card{count('notify') === 1 ? '' : 's'} · {links.length} wire{links.length === 1 ? '' : 's'}
        <span> — a reply button can have two wires: one to the next message, one to Notify setter (dashed).</span>
      </p>
    </>
  )
}

// ---- the list of boards ----------------------------------------------------------------------------
function BoardList({ boards, clashes, onOpen, onAdd, onDelete }) {
  return (
    <>
      <div className="afn-head">
        <div>
          <h2>WhatsApp Retargeting</h2>
        </div>
        <div className="afn-actions">
          <button type="button" className="afn-btn afn-btn--primary" onClick={onAdd}>+ Add board</button>
        </div>
      </div>
      {boards.length ? (
        <div className="wart-boards">
          {boards.map((b) => {
            const statuses = b.cards.filter((c) => c.kind === 'start').flatMap(startStatuses).map(statusLabel)
            const msgs = b.cards.filter((c) => c.kind === 'msg').length
            const notes = b.cards.filter((c) => c.kind === 'notify').length
            const n = clashes.filter((c) => c.boardIds.includes(b.id)).length
            return (
              <div key={b.id} className="wart-bcard" role="button" tabIndex={0} onClick={() => onOpen(b.id)} onKeyDown={(e) => e.key === 'Enter' && onOpen(b.id)}>
                <div className="wart-bcard__top">
                  <b className="wart-bcard__name">{b.name}</b>
                  <span className={`wart-onchip${b.enabled ? ' is-on' : ''}`}>{b.enabled ? 'ON' : 'OFF'}</span>
                  <button
                    type="button"
                    className="wart-x"
                    title="Delete board"
                    aria-label={`Delete board ${b.name}`}
                    onClick={(e) => { e.stopPropagation(); onDelete(b) }}
                  >×</button>
                </div>
                <div className="wart-chips">
                  {statuses.length ? statuses.map((s) => <span key={s} className="wart-chip">{s}</span>) : <span className="afn-muted wart-small">No starting status yet</span>}
                </div>
                <div className="wart-bcard__meta">
                  <span>{msgs} message{msgs === 1 ? '' : 's'}{notes ? ` · ${notes} notify` : ''} · {b.links.length} wire{b.links.length === 1 ? '' : 's'}</span>
                  <span>Edited {ago(b.updatedAt)}</span>
                </div>
                {n > 0 && <div className="wart-bcard__warn">⚠ {n} clash{n === 1 ? '' : 'es'} — open to see</div>}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="afn-card wart-noboards">
          <b>No boards yet</b>
          <span className="afn-muted">Press <b>+ Add board</b> to build your first WhatsApp follow-up flow.</span>
        </div>
      )}
    </>
  )
}

// The last sends (and dry runs / skips) the server logged — so a status saved on the Sales pages can be
// checked here without looking at a phone.
const RESULT_TEXT = { sent: 'Sent', dry_run: 'Dry run', skipped: 'Skipped', failed: 'Failed', scheduled: 'Scheduled', cancelled: 'Cancelled', notified: 'Setter notified' }
const whenText = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
function SendLog() {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let off = false
    adminApi.waSends().then((r) => { if (!off) setRows(r?.sends || []) }).catch((e) => { if (!off) setErr(e.message || 'not loaded') })
    return () => { off = true }
  }, [])
  return (
    <section className="afn-card">
      <h3 className="afn-h3">Recent sends</h3>
      {err ? <p className="afn-err wart-small">{err}</p>
        : !rows ? <p className="afn-muted wart-small">Loading…</p>
          : !rows.length ? <p className="afn-muted wart-small">Nothing yet. When a setter saves a status that starts a board (or a coach marks No show), it shows here.</p>
            : (
              <div className="afn-scroll">
                <table className="afn-table wart-log">
                  <thead><tr><th>When</th><th>Lead</th><th>Status</th><th>Board</th><th>Template</th><th>Result</th><th>Note</th></tr></thead>
                  <tbody>
                    {rows.slice(0, 50).map((r, i) => (
                      <tr key={`${r.at}-${i}`}>
                        <td>{new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                        <td className="afn-mono">{r.phone}</td>
                        <td>{r.test ? <span className="wart-testtag">TEST</span> : null}{r.status === 'reply' ? `Tapped “${r.button || '?'}”` : statusLabel(r.status)}</td>
                        <td>{r.board || '—'}</td>
                        <td className="afn-mono">{r.template || '—'}</td>
                        <td className={`wart-res wart-res--${r.result}`}>{RESULT_TEXT[r.result] || r.result}</td>
                        <td className="afn-muted">{r.why || (r.dueAt ? `goes ${whenText(r.dueAt)}` : '') || (r.messageId ? `id ${r.messageId}` : '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
    </section>
  )
}

// Unsaved changes, then the person tries to leave: Save / Don't save / Stay.
function LeaveDialog({ busy, error, onSave, onDiscard, onStay }) {
  return (
    <Modal title="Save your changes?" onClose={onStay}>
      <p className="afn-muted wart-small">You changed this board but haven’t saved it. If you leave without saving, the changes are lost.</p>
      {error && <p className="afn-err wart-small">Not saved: {error}</p>}
      <div className="wart-modal__actions">
        <button type="button" className="afn-btn" onClick={onStay} disabled={busy}>Stay here</button>
        <button type="button" className="afn-btn" onClick={onDiscard} disabled={busy}>Don’t save</button>
        <button type="button" className="afn-btn afn-btn--primary" autoFocus onClick={onSave} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  )
}

// What "unsaved" compares: everything except where the view is panned / zoomed to.
const contentOf = (list) => JSON.stringify((list || []).map(({ view, ...b }) => b)) // eslint-disable-line no-unused-vars

// Ad Farmer tab ids by label, so a tab click held back by "Save your changes?" can be finished afterwards.
const TAB_BY_LABEL = new Map(NAV.map((n) => [n.label, n.id]))

export default function WhatsAppRetargetingPage() {
  const [boards, setBoards] = useState(null) // the draft — what is on screen; null while the server is asked
  const boardsRef = useRef(boards)
  boardsRef.current = boards
  const [saved, setSaved] = useState(null) // what the server has
  const savedRef = useRef(saved)
  savedRef.current = saved
  const [openId, setOpenId] = useState(null)
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState(null) // { clashes, next } waiting for the user's answer
  const [info, setInfo] = useState({ sending: false, doubletick: false, templates: 'sample', tplError: '', loadError: '' })
  const [save, setSave] = useState({ busy: false, error: '' })
  const [leave, setLeave] = useState(null) // { go } — a way out held back until Save / Don't save
  const [, setTplVer] = useState(0)

  // Boards from the server. The first time, boards built in this browser before the server kept them are
  // moved up and saved once.
  useEffect(() => {
    let off = false
    adminApi.waBoards().then(async (r) => {
      if (off) return
      let server = Array.isArray(r?.boards) ? r.boards : []
      if (!server.length) {
        const local = loadLocalBoards()
        if (local.length) { try { await adminApi.waBoardsSave(local); server = local } catch { /* stays local-only */ } }
      }
      if (off) return
      setSaved(server)
      setBoards(server)
      setInfo((i) => ({ ...i, sending: Boolean(r?.sending), doubletick: Boolean(r?.doubletick) }))
    }).catch((e) => {
      if (off) return
      setBoards([])
      setInfo((i) => ({ ...i, loadError: e.message || 'could not load the boards' }))
    })
    adminApi.waTemplates().then((r) => {
      if (off || !r?.templates?.length) return
      TEMPLATES = r.templates
      setTplVer((v) => v + 1)
      setInfo((i) => ({ ...i, templates: 'doubletick' }))
    }).catch((e) => { if (!off) setInfo((i) => ({ ...i, tplError: e.message || 'DoubleTick did not answer' })) })
    return () => { off = true }
  }, [])

  const dirty = Boolean(boards && saved && contentOf(boards) !== contentOf(saved))
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  // Save button: the whole draft goes to the server.
  const saveAll = useCallback(async () => {
    const list = boardsRef.current || []
    setSave({ busy: true, error: '' })
    try {
      await adminApi.waBoardsSave(list)
      setSaved(list)
      setSave({ busy: false, error: '' })
      return true
    } catch (e) {
      setSave({ busy: false, error: e.message || 'not saved' })
      return false
    }
  }, [])
  // Save only `change(savedList)` — for actions that act at once (new board, delete, ON/OFF) without
  // sweeping unsaved card edits along.
  const saveSavedWith = useCallback(async (change) => {
    const next = change(savedRef.current || [])
    await adminApi.waBoardsSave(next)
    setSaved(next)
    return next
  }, [])

  // Leaving with unsaved changes: the sidebar, the Marketing tabs and closing / reloading the browser tab.
  const bypass = useRef(false)
  useEffect(() => {
    const onClick = (e) => {
      if (!dirtyRef.current || bypass.current) return
      const el = e.target.closest?.('.adm-side a, .adm-side button, .nav__item, .navmore__item')
      if (!el || el.closest('.wart')) return
      e.preventDefault()
      e.stopPropagation()
      const tabId = (el.classList.contains('nav__item') || el.classList.contains('navmore__item')) ? TAB_BY_LABEL.get(el.textContent.trim()) : null
      setLeave({
        go: () => {
          if (tabId) { window.dispatchEvent(new CustomEvent('adfarmer:goto', { detail: tabId })); return }
          bypass.current = true
          try { el.click() } finally { bypass.current = false }
        },
      })
    }
    const onUnload = (e) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = '' } }
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => { document.removeEventListener('click', onClick, true); window.removeEventListener('beforeunload', onUnload) }
  }, [])

  const open = (boards || []).find((b) => b.id === openId) || null
  const clashes = findClashes(boards || [])

  // Layout-only change (pan, zoom, moving a card): never a clash, so no check.
  const setOpenBoard = useCallback((fn) => {
    setBoards((list) => list.map((b) => (b.id === openId ? fn(b) : b)))
  }, [openId])
  // A change to the flow: work out the boards after it, and if that makes a clash that wasn't there
  // before, ask first.
  const commit = useCallback((fn) => {
    const cur = boardsRef.current
    const next = cur.map((b) => (b.id === openId ? { ...fn(b), updatedAt: Date.now() } : b))
    const before = new Set(findClashes(cur).map((c) => c.key))
    const fresh = findClashes(next).filter((c) => !before.has(c.key))
    if (fresh.length) setPending({ clashes: fresh, next })
    else setBoards(next)
  }, [openId])

  const createBoard = async (name) => {
    const b = makeBoard(name, { enabled: false })
    setAdding(false)
    try { await saveSavedWith((list) => [b, ...list]) } catch (e) { setSave({ busy: false, error: e.message || 'not saved' }) }
    setBoards((list) => [b, ...list])
    setOpenId(b.id)
  }
  const renameBoard = (name) => {
    const taken = boards.some((b) => b.id !== openId && b.name.toLowerCase() === name.toLowerCase())
    const finalName = taken ? `${name} (2)` : name
    setBoards((list) => list.map((b) => (b.id === openId ? { ...b, name: finalName, updatedAt: Date.now() } : b)))
  }
  const deleteBoard = async (b) => {
    if (!window.confirm(`Delete the board “${b.name}” and all its wiring?`)) return
    try {
      await saveSavedWith((list) => list.filter((x) => x.id !== b.id))
      setBoards((list) => list.filter((x) => x.id !== b.id))
    } catch (e) { setSave({ busy: false, error: e.message || 'not deleted' }) }
  }
  // ON / OFF acts at once (saved straight away); unsaved card edits stay a draft.
  const toggleBoard = async (id, enabled) => {
    try {
      await saveSavedWith((list) => list.map((b) => (b.id === id ? { ...b, enabled } : b)))
      setBoards((list) => list.map((b) => (b.id === id ? { ...b, enabled } : b)))
    } catch (e) { setSave({ busy: false, error: e.message || 'not switched' }) }
  }

  // "← All boards" with unsaved changes asks first.
  const backToList = () => {
    if (dirtyRef.current) setLeave({ go: () => setOpenId(null) })
    else setOpenId(null)
  }
  const leaveSave = async () => { if (await saveAll()) { const go = leave?.go; setLeave(null); go?.() } }
  const leaveDiscard = () => { const go = leave?.go; setBoards(savedRef.current || []); setLeave(null); setSave({ busy: false, error: '' }); go?.() }

  if (!boards) return <div className="afn wart"><p className="afn-muted">Loading boards…</p></div>

  return (
    <div className="afn wart">
      {open ? (
        <BoardEditor
          key={open.id}
          board={open}
          otherBoards={boards.filter((b) => b.id !== open.id)}
          clashes={clashes.filter((c) => c.boardIds.includes(open.id))}
          setBoard={setOpenBoard}
          commit={commit}
          onBack={backToList}
          onRename={renameBoard}
          saveNow={saveAll}
          dirty={dirty}
          saving={save.busy}
          onSave={saveAll}
          onToggle={(on) => toggleBoard(open.id, on)}
        />
      ) : (
        <BoardList boards={boards} clashes={clashes} onOpen={setOpenId} onAdd={() => setAdding(true)} onDelete={deleteBoard} />
      )}
      <div className="wart-status">
        <span className={info.sending ? 'wart-on' : 'wart-off'}>
          {info.sending ? 'Server sending ON — boards switched ON reach real leads' : 'Server sending OFF — real leads get a dry run; Test still sends'}
        </span>
        <span>
          {info.templates === 'doubletick'
            ? `${TEMPLATES.length} DoubleTick templates`
            : `Sample templates — ${info.doubletick ? `DoubleTick: ${info.tplError || 'loading…'}` : 'DoubleTick key not set'}`}
        </span>
        <span className={save.error || info.loadError ? 'afn-err' : dirty ? 'wart-unsaved' : ''}>
          {info.loadError ? `Boards not loaded: ${info.loadError}`
            : save.error ? `Not saved: ${save.error}`
              : save.busy ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved'}
        </span>
      </div>
      {!open && <SendLog />}

      {adding && <NewBoardDialog names={boards.map((b) => b.name)} onCreate={createBoard} onClose={() => setAdding(false)} />}
      {pending && (
        <ClashDialog
          clashes={pending.clashes}
          onCancel={() => setPending(null)}
          onGo={() => { setBoards(pending.next); setPending(null) }}
        />
      )}
      {leave && <LeaveDialog busy={save.busy} error={save.error} onSave={leaveSave} onDiscard={leaveDiscard} onStay={() => setLeave(null)} />}
    </div>
  )
}
