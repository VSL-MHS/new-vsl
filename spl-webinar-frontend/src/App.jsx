import { useEffect, useRef, useState } from 'react'
import BookingModalHost from './components/BookingModalHost.jsx'
import { checkLead, cleanNameInput, toLocalPhone, NAME_MAX } from './components/LeadDetails.jsx'
import { getLead, saveLead } from './lib/session.js'
import { consultV2 as c } from './content.js'
import { getPublicAvailability, visitorId } from './lib/splApi.js'
import AvailabilityBox from './components/AvailabilityBox.jsx'
import './consult-v2.css'

// ---------------------------------------------------------------------------
// Real availability (set in /admin, counted from real paid bookings).
// Re-read every 5 seconds (live for every visitor, no refresh); the countdown ticks locally to the fixed closing time.
// Any error → no box and the page books exactly as before.
// ---------------------------------------------------------------------------
function useAvailability() {
  const [a, setA] = useState(null)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    let alive = true
    const vid = visitorId()
    const load = () => getPublicAvailability(document.visibilityState === 'visible' ? vid : '').then((d) => { if (alive) setA(d?.enabled ? d : null) }).catch(() => { if (alive) setA(null) })
    load()
    const poll = setInterval(load, 5_000)
    const onShow = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { alive = false; clearInterval(poll); document.removeEventListener('visibilitychange', onShow) }
  }, [])

  useEffect(() => {
    if (!a?.closesAt) return undefined
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [a?.closesAt])

  if (!a) return null
  const msLeft = a.closesAt ? Date.parse(a.closesAt) - now : null
  const closed = a.closed || (msLeft != null && msLeft <= 0)
  return { ...a, msLeft, closed, stop: closed || a.full }
}


// ============================================================================
// SPL Webinar page — VERSION 2 (2026-11-21), a 1:1 port of the
// "My Health School · Version 2" design. The previous page is kept unchanged
// in AppV1.jsx (swap the import in main.jsx to go back).
//
// Booking flow (unchanged underneath):
//   any "Book My Consultation" button → Name + Mobile pop-up (DetailsModal)
//   → checkLead (same rules as before) → saveLead → 'spl-pay'
//   → BookingModalHost/BookingModal registers the lead + opens Razorpay.
//
// CRITICAL LAYOUT RULE kept from v1: no nav, no outbound links. The only
// interactive elements are the booking buttons, the pop-up and the FAQ.
// ============================================================================

// My Health School wings logo (public/v2/mhs-logo-green.png, also the favicon).
const LOGO = <img src="/v2/mhs-logo-green.png" alt="" width="256" height="256" />

const ICONS = {
  calendar: 'M6 10h20v17H6zM10 6v8m12-8v8M6 16h20M11 21h4m3 0h3',
  chat: 'M26 15a10 10 0 0 1-10 10H9l-5 4 1-9A10 10 0 1 1 26 15ZM10 13h10m-10 5h6',
  steps: 'M7 25v-5h6v-6h6V8h7M21 8h5v5',
}

// Name + Mobile pop-up, in the design's modal style.
function DetailsModal({ onClose, initialError = '' }) {
  const saved = getLead()
  const [name, setName] = useState(saved?.name || '')
  const [phone, setPhone] = useState(saved?.phone || '')
  const [err, setErr] = useState({ field: '', text: initialError })
  const nameRef = useRef(null)
  const phoneRef = useRef(null)

  // The page redraws every few seconds (live appointments number), and each
  // redraw hands us a NEW onClose function. Keep the latest one in a ref so the
  // effects below run once — otherwise the cursor jumped back to Full name.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Focus the first empty box once, when the pop-up opens.
  useEffect(() => {
    ;(saved?.name && !saved?.phone ? phoneRef : nameRef).current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function submit(e) {
    e.preventDefault()
    const r = checkLead(name, phone)
    if (r.error) {
      setErr({ field: r.field, text: r.error })
      ;(r.field === 'name' ? nameRef : phoneRef).current?.focus()
      return
    }
    saveLead({ name: r.name, phone: r.phone })
    onClose()
    // BookingModalHost listens for this and opens the Razorpay payment.
    window.dispatchEvent(new CustomEvent('spl-pay'))
  }

  return (
    <div className="v2-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      {/* a div, not a section: `.v2 section { padding: 0 }` would strip its padding */}
      <div className="v2-modal" role="dialog" aria-modal="true" aria-labelledby="v2-details-title">
        <div className="close-row">
          <span className="tag">{c.detailsTag}</span>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <h2 id="v2-details-title">{c.detailsTitle}</h2>
        <p>{c.detailsIntro}</p>
        <form onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="v2-name">Full name</label>
            <input
              id="v2-name"
              ref={nameRef}
              placeholder="Your name"
              autoComplete="name"
              maxLength={NAME_MAX}
              value={name}
              aria-invalid={err.field === 'name'}
              onChange={(e) => { setName(cleanNameInput(e.target.value)); setErr({ field: '', text: '' }) }}
            />
          </div>
          <div className="field">
            <label htmlFor="v2-phone">Mobile number</label>
            <div className="phone-row">
              <span className="cc">+91</span>
              <input
                id="v2-phone"
                ref={phoneRef}
                type="tel"
                inputMode="numeric"
                placeholder="9876543210"
                autoComplete="tel-national"
                value={phone}
                aria-invalid={err.field === 'phone'}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '')
                  // Full 10 digits + one more key press → ignore it (don't treat
                  // the typed number's leading 9 1 as a +91 prefix). Pastes /
                  // autofill (+91…, 0…) are cleaned to the 10-digit number.
                  setPhone(phone.length === 10 && digits.length === 11 ? phone : toLocalPhone(digits))
                  setErr({ field: '', text: '' })
                }}
              />
            </div>
          </div>
          {err.text && <p className="err" role="alert">{err.text}</p>}
          <button type="submit" className="book-btn">{c.detailsSubmit}</button>
        </form>
      </div>
    </div>
  )
}

export default function App() {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [detailsErr, setDetailsErr] = useState('')

  // Payment step failed (or "Try again") → back to THIS pop-up, never the old form.
  useEffect(() => {
    const onBack = (e) => { setDetailsErr(e.detail?.error || ''); setDetailsOpen(true) }
    window.addEventListener('spl-details', onBack)
    return () => window.removeEventListener('spl-details', onBack)
  }, [])
  const [stickyOn, setStickyOn] = useState(false)
  const bookRef = useRef(null)

  // Page-level look (white bg, Manrope, no old 120px bottom padding).
  useEffect(() => {
    document.body.classList.add('is-v2')
    return () => document.body.classList.remove('is-v2')
  }, [])

  // Phone: show the sticky bottom button once the main button scrolls off the top.
  useEffect(() => {
    const el = bookRef.current
    if (!el || !('IntersectionObserver' in window)) return undefined
    const io = new IntersectionObserver(([entry]) => {
      setStickyOn(!entry.isIntersecting && entry.boundingClientRect.bottom < 0)
    }, { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const avail = useAvailability()
  // Full or closed → buttons stop taking payments (admin reopens in /admin).
  const stopped = Boolean(avail?.stop)
  const bookLabel = !stopped ? c.bookLabel : avail.closed ? 'Booking closed' : 'Fully booked'
  const openDetails = () => { if (!stopped) { setDetailsErr(''); setDetailsOpen(true) } }

  return (
    <div className={`v2${detailsOpen ? ' modal-open' : ''}`}>
      <main className="page">
        <header className="brand-row">
          <div className="brand">
            <span className="logo">{LOGO}</span>
            <div>
              <div className="brand-name">{c.brandName}</div>
              <div className="brand-tag">{c.brandTag}</div>
            </div>
          </div>
        </header>

        <div className="hero-grid">
          <section className="hero">
            <p className="eyebrow">{c.eyebrow}</p>
            <h1>
              <span className="desktop-title">{c.desktopTitle[0]}<br /><em>{c.desktopTitle[1]}</em></span>
              <span className="mobile-title">{c.mobileTitle[0]}<br /><em>{c.mobileTitle[1]}</em></span>
            </h1>
            <div className="hero-image">
              <img src="/v2/consult-hero.webp" alt={c.imageAlt} width="1100" height="619" fetchpriority="high" />
              <div className="image-caption"><strong>{c.imageCaption}</strong><span>{c.imageCaptionSub}</span></div>
            </div>
            <p className="image-note">{c.imageNote}</p>
            <div className="hero-benefits">
              {c.heroBenefits.map((b) => <span key={b}>{b}</span>)}
            </div>
          </section>

          <aside className="booking" aria-label="Book your consultation">
            <div className="decision-panel">
              <p className="consult-tag">{c.consultTag}</p>
              <h2 className="decision-title">{c.decisionTitle}</h2>
              <div className="fee-row">
                <span>{c.feeLabel[0]}<br />{c.feeLabel[1]}</span>
                <strong>{c.price}</strong>
              </div>
              <button type="button" className="book-btn" ref={bookRef} onClick={openDetails} disabled={stopped}>{bookLabel}</button>
            </div>
            {avail && <AvailabilityBox a={avail} />}
          </aside>
        </div>

        <section className="support">
          <h2>{c.supportHeading}</h2>
          <p className="support-lead">{c.supportLead}</p>
          <div className="benefit-grid">
            {c.benefits.map((b) => (
              <article className="benefit-card" key={b.title}>
                <div className="benefit-icon">
                  <svg viewBox="0 0 32 32" aria-hidden="true"><path d={ICONS[b.icon]} /></svg>
                </div>
                <h3>{b.title}</h3>
                <p>{b.body}</p>
              </article>
            ))}
          </div>
        </section>

        <div className="lower-grid">
          <section>
            <h2>{c.stepsHeading}</h2>
            <div className="step-list">
              {c.steps.map((s, i) => (
                <div className="how-step" key={s.title}>
                  <span className="step-no">{i + 1}</span>
                  <div><strong>{s.title}</strong><p>{s.body}</p></div>
                </div>
              ))}
            </div>
          </section>
          <section className="v2-faq">
            <h2>{c.faqHeading}</h2>
            {c.faq.map((f) => (
              <details key={f.q}><summary>{f.q}</summary><p>{f.a}</p></details>
            ))}
          </section>
        </div>

        <footer className="footer"><span>{c.footer}</span></footer>
      </main>

      <div className={`v2-sticky${stickyOn ? ' visible' : ''}`}>
        <button type="button" className="book-btn" onClick={openDetails} disabled={stopped}>{bookLabel}</button>
      </div>

      {detailsOpen && <DetailsModal initialError={detailsErr} onClose={() => setDetailsOpen(false)} />}

      {/* Payment modal — opened by DetailsModal ('spl-pay') once Name + Phone are valid */}
      <BookingModalHost />
    </div>
  )
}
