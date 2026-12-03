/* ==========================================================================
   A CLEAR (✕) BUTTON ON EVERY SEARCH BOX

   Appears at the right end of a search input as soon as there is something typed, and empties it with
   one tap. It is added by watching the page (and the Ad Farmer shadow tree) for search-like inputs
   rather than editing every screen, so every search in the app gets it, including the ones added
   later. A box that already has its own clear button is left alone.

   The box is cleared the way a person would: the value is set through the browser's own setter and an
   `input` event is sent, so React (which owns the field) sees it as typing and updates its state.
   ========================================================================== */

const SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set

const TEXT_TYPES = ['', 'text', 'search']

function looksLikeSearch(el) {
  if (!el || el.tagName !== 'INPUT') return false
  const type = String(el.getAttribute('type') || 'text').toLowerCase()
  if (!TEXT_TYPES.includes(type)) return false
  if (el.disabled || el.readOnly || el.hidden) return false
  const parent = el.parentElement
  const hint = [
    el.placeholder, el.getAttribute('aria-label'), el.name, el.id, el.className,
    parent && parent.className, parent && parent.parentElement && parent.parentElement.className,
  ].map((v) => String(v && v.baseVal !== undefined ? v.baseVal : v || '')).join(' ').toLowerCase()
  return type === 'search' || /search|find|where is|filter by/.test(hint)
}

// A box's own clear button: one named for the search (class search-x / search-clear, or labelled "Clear search"),
// or any clear-looking button sitting right beside the input. A page-level "Clear filters" button elsewhere in the
// same row is NOT this box's clear button.
const OWN_CLEAR = '[class*="search-x"], [class*="search-clear"], button[aria-label*="clear search" i]'
function ownClearOf(el) {
  const parent = el.parentElement
  if (!parent) return null
  const named = parent.querySelector(`${OWN_CLEAR}:not(.sc-clear)`)
  if (named) return named
  const near = [el.previousElementSibling, el.nextElementSibling].find(
    (n) => n && !n.classList.contains('sc-clear') && n.matches('button[aria-label*="lear" i], [class*="clear"]'),
  )
  return near || null
}
function alreadyHasClear(el) {
  const parent = el.parentElement
  if (!parent) return true
  return !!ownClearOf(el) || !!parent.querySelector('.sc-clear')
}

// A type="search" box already has the browser's own ✕ (styled app-wide in vsl-theme.css, the
// "one ✕, right side, only while typing" rule of 2026-12-02) — adding this one made TWO (the user
// saw both in Sales → Leads' search, 2026-12-03). Only plain text boxes get this helper's ✕.
const nativeClear = (el) => String(el.getAttribute('type') || '').toLowerCase() === 'search'

function wire(el, tracked) {
  if (el.__scWired || !looksLikeSearch(el) || nativeClear(el) || alreadyHasClear(el)) return
  const parent = el.parentElement
  el.__scWired = true

  if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative'
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'sc-clear'
  btn.setAttribute('aria-label', 'Clear search')
  btn.title = 'Clear'
  btn.tabIndex = -1
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
  Object.assign(btn.style, {
    position: 'absolute', display: 'none', alignItems: 'center', justifyContent: 'center',
    width: '20px', height: '20px', padding: '0', border: '0', borderRadius: '50%', cursor: 'pointer',
    background: 'rgba(100, 90, 140, 0.22)', color: 'inherit', zIndex: '5', lineHeight: '1',
  })

  const place = () => {
    btn.style.left = `${el.offsetLeft + el.offsetWidth - 28}px`
    btn.style.top = `${el.offsetTop + Math.max(0, (el.offsetHeight - 20) / 2)}px`
  }
  const sync = () => {
    // The box is gone (a page moved its search elsewhere — Sales → Leads moves it into the top
    // bar once the header is ready): take the ✕ away with it. Before 2026-12-03 it was only left
    // alone, so a ✕ showing at that moment stayed frozen over whatever took the box's place
    // (the Leads date filter's "1D").
    if (!el.isConnected) { btn.remove(); return }
    // A box that is on the page but not drawn (display: none — a phone-only copy on a computer) gets no ✕.
    const drawn = el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
    const on = drawn && !!el.value && document.activeElement !== null
    // A box that draws its own clear button once it has text (it did not have one when this was wired) keeps
    // just that one - two ✕ side by side was the result of both showing.
    if (ownClearOf(el) || nativeClear(el)) { btn.style.display = 'none'; return }
    btn.style.display = on ? 'inline-flex' : 'none'
    if (on) place()
  }
  btn.addEventListener('mousedown', (e) => e.preventDefault()) // keep the caret in the box
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (SETTER) SETTER.call(el, '')
    else el.value = ''
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    el.focus()
    sync()
  })
  // The page's own ✕ (rendered by React a moment after the keystroke) must hide this one straight away, not on the next tick.
  el.addEventListener('input', () => { sync(); setTimeout(sync, 0); setTimeout(sync, 80) })
  new MutationObserver(sync).observe(parent, { childList: true })
  el.addEventListener('focus', sync)
  el.addEventListener('blur', () => setTimeout(sync, 0))
  el.style.paddingRight = '30px'
  parent.appendChild(btn)
  tracked.add({ el, sync })
  sync()
}

/* Start watching `root` (the document, or a shadow root). Returns a function that stops it. */
export function enableSearchClear(root = document) {
  const tracked = new Set()
  const scan = (node) => {
    if (!node || node.nodeType !== 1) return
    if (node.tagName === 'INPUT') wire(node, tracked)
    else node.querySelectorAll && node.querySelectorAll('input').forEach((i) => wire(i, tracked))
  }
  scan(root.documentElement || root.host || root)
  root.querySelectorAll && root.querySelectorAll('input').forEach((i) => wire(i, tracked))
  const mo = new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(scan)))
  mo.observe(root, { childList: true, subtree: true })
  // A value changed from code (another button cleared it, a page reset it) sends no event.
  const timer = setInterval(() => {
    tracked.forEach((t) => {
      if (!t.el.isConnected) { t.sync(); tracked.delete(t); return }   // sync removes the box's ✕
      t.sync()
    })
  }, 600)
  return () => { mo.disconnect(); clearInterval(timer) }
}
