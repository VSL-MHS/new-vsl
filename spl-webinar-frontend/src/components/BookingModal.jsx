import { useEffect, useRef, useState } from 'react'
import { api, getAppEventId } from '../lib/api.js'
import { getLead, saveLead } from '../lib/session.js'
import { isFreeFunnel } from '../lib/funnel.js'
import { trackApplication, trackInitiateCheckout, trackPurchase, setPixelUserData } from '../lib/tracking.js'
import ThankYou from './ThankYou.jsx'

const isFree = isFreeFunnel()

// SPL Webinar (1to1consult.myhealthschool.in): ALWAYS direct pay. The page's
// own Name + Phone fields (LeadDetails) are checked first and saved as the lead,
// then this modal opens and goes straight to Razorpay — no second form.
const DIRECT_PAY = !isFree

function fmtDate(iso) {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
}

// ---- Monthly calendar: only dates with open seats are clickable; the rest
// look embedded (recessed) so visitors instantly read them as unavailable.
const BK_WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
const pad2 = (n) => String(n).padStart(2, '0')

function SlotCalendar({ availableDates, selected, onPick }) {
  const avail = new Set(availableDates)
  const base = selected || availableDates[0]
  const d0 = base ? new Date(base + 'T00:00:00') : new Date()
  const [view, setView] = useState({ y: d0.getFullYear(), m: d0.getMonth() })

  const iso = (y, m, d) => `${y}-${pad2(m + 1)}-${pad2(d)}`
  const firstWd = (new Date(view.y, view.m, 1).getDay() + 6) % 7 // Monday-first
  const days = new Date(view.y, view.m + 1, 0).getDate()
  const label = new Date(view.y, view.m, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' })
  const move = (delta) => {
    let m = view.m + delta, y = view.y
    if (m < 0) { m = 11; y -= 1 } else if (m > 11) { m = 0; y += 1 }
    setView({ y, m })
  }
  const cells = []
  for (let i = 0; i < firstWd; i++) cells.push(null)
  for (let d = 1; d <= days; d++) cells.push(d)

  return (
    <div className="bk-cal">
      <div className="bk-cal-head">
        <button type="button" className="bk-cal-nav" onClick={() => move(-1)} aria-label="Previous month">‹</button>
        <span className="bk-cal-month">{label}</span>
        <button type="button" className="bk-cal-nav" onClick={() => move(1)} aria-label="Next month">›</button>
      </div>
      <div className="bk-cal-grid">
        {BK_WEEKDAYS.map((w) => <span key={w} className="bk-cal-wd">{w}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={`b${i}`} />
          const dISO = iso(view.y, view.m, d)
          const ok = avail.has(dISO)
          return (
            <button
              key={dISO}
              type="button"
              disabled={!ok}
              className={`bk-day ${ok ? 'is-avail' : ''} ${dISO === selected ? 'is-sel' : ''}`}
              onClick={() => onPick(dISO)}
            >
              {d}
            </button>
          )
        })}
      </div>
    </div>
  )
}
function loadRazorpay() {
  return new Promise((resolve) => {
    if (window.Razorpay) return resolve(true)
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = () => resolve(true)
    s.onerror = () => resolve(false)
    document.body.appendChild(s)
  })
}

export default function BookingModal({ onClose }) {
  const lead = getLead()
  // Known visitor on the direct-pay build → no second name/number form.
  const direct = DIRECT_PAY && Boolean(lead?.name && lead?.phone)
  const autoStarted = useRef(false) // StrictMode runs effects twice — one order only
  const [name, setName] = useState(lead?.name || '')
  const [phone, setPhone] = useState(lead?.phone || '')

  const [dates, setDates] = useState([])
  const [date, setDate] = useState('')
  const [times, setTimes] = useState([])
  const [time, setTime] = useState('')

  const [status, setStatus] = useState(direct ? 'paying' : 'form') // form | paying | done | failed
  const [err, setErr] = useState('')
  const [confirmed, setConfirmed] = useState(null) // {date,time}
  const [secsLeft, setSecsLeft] = useState(0)
  const [paymentLink, setPaymentLink] = useState(null) // hosted rzp.io page, if configured
  const holdTimer = useRef(null)
  const pollTimer = useRef(null)
  const rzpRef = useRef(null)
  const doneRef = useRef(false)
  const convFired = useRef(false) // conversion pixels fired once on success
  const orderIdRef = useRef(null) // razorpay order id → tb_purchase event_id
  // Real amount of THIS order, in rupees. Reported to Meta as the purchase value
  // so a ₹1 test order is sent as ₹1 — a hardcoded 199 would tell Meta a ₹199
  // sale happened and skew ROAS / any value-based Custom Conversion.
  const paidRupeesRef = useRef(null)
  const linkModeRef = useRef(false)
  const payingPhone = useRef('')
  const attemptSince = useRef(0) // epoch secs when this pay attempt began

  // Direct-pay build: open the ₹199 payment as soon as the modal opens.
  useEffect(() => {
    if (!direct || autoStarted.current) return
    autoStarted.current = true
    confirmAndPay()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // load config (payment link) on open
  useEffect(() => {
    // SPL Webinar never uses the hosted rzp.io payment link (that page has a
    // fixed ₹199 amount). It always creates an order, so the backend's price for
    // this host (SPL_WEBINAR_PRICE_PAISE, ₹199) is what gets charged.
    return () => {
      clearInterval(holdTimer.current)
      clearInterval(pollTimer.current)
    }
  }, [])

  // Fire the conversion pixels the moment the success view renders (once). Doing
  // it here — not inside finish() — guarantees the Purchase event fires after the
  // Thank You UI is on screen, on this same page, so Pixel Helper picks it up.
  useEffect(() => {
    if (status !== 'done' || convFired.current) return
    convFired.current = true
    if (!isFree) {
      const eventID = orderIdRef.current ? `order_${orderIdRef.current}` : undefined
      // Send what was ACTUALLY charged (falls back to the list price only if the
      // order didn't report an amount), so test orders aren't reported as ₹199.
      trackPurchase(paidRupeesRef.current ?? 199, 'INR', { eventID })
    }
  }, [status])

  // Safety net for UPI QR payments: the Razorpay success callback doesn't
  // always fire (QR scanned on a phone, tab in background…), so poll the
  // backend — it checks with Razorpay directly and confirms the booking.
  function startPaymentPoll(phone, orderId) {
    clearInterval(pollTimer.current)
    let ticks = 0
    pollTimer.current = setInterval(async () => {
      if (++ticks > 180) {
        // ~15 min with no confirmed payment → treat as failed/timed-out
        clearInterval(pollTimer.current)
        if (linkModeRef.current) fail("We didn't receive your payment. Please try again.")
        return
      }
      try {
        const s = await api.paymentStatus(phone, orderId, attemptSince.current)
        if (s.paid) {
          finish({ date: s.date, time: s.time })
          try { rzpRef.current?.close?.() } catch { /* modal may already be gone */ }
        }
      } catch { /* transient network error — keep polling */ }
    }, 5000)
  }

  async function pickDate(d) {
    setDate(d)
    setTime('')
    setTimes([])
    try {
      setTimes(await api.slotsForDate(d))
    } catch {
      setErr('Could not load times.')
    }
  }

  function startHoldCountdown(expiresAtIso) {
    clearInterval(holdTimer.current)
    const tick = () => {
      const left = Math.max(0, Math.round((new Date(expiresAtIso) - new Date()) / 1000))
      setSecsLeft(left)
      if (left <= 0) {
        clearInterval(holdTimer.current)
        // hosted-link payer ran out the hold window without a confirmed payment
        if (linkModeRef.current && !doneRef.current) {
          fail('Your slot hold expired before payment came through. Please book again.')
        }
      }
    }
    tick()
    holdTimer.current = setInterval(tick, 1000)
  }

  function fail(reason) {
    if (doneRef.current) return // a real confirmation already won
    clearInterval(holdTimer.current)
    clearInterval(pollTimer.current)
    setErr(reason || '')
    setStatus('failed')
  }

  // SPL v2 page: never show this file's old "Confirm your details" form.
  // Close and reopen the NEW Name + Mobile pop-up (App.jsx listens for
  // 'spl-details'), carrying the error so the visitor sees what went wrong.
  function backToForm(message = '') {
    if (direct) {
      onClose()
      window.dispatchEvent(new CustomEvent('spl-details', { detail: { error: message } }))
      return true
    }
    return false
  }

  // Reset back to the form so the payer can retry.
  function retry() {
    if (backToForm()) return
    doneRef.current = false
    linkModeRef.current = false
    clearInterval(holdTimer.current)
    clearInterval(pollTimer.current)
    setErr('')
    setSecsLeft(0)
    setStatus('form')
  }

  async function confirmAndPay() {
    setErr('')
    // Name: letters (and spaces) only — no digits or symbols.
    const cleanName = name.trim()
    // Direct pay: the name was already accepted on the squeeze page (it may be
    // in Tamil script), so only require it to be present.
    if (direct ? !cleanName : !/^[A-Za-z][A-Za-z ]*$/.test(cleanName)) {
      setErr('Please enter your name (letters only).')
      return
    }
    // Indian mobile: 10 digits starting 6–9. Strip a leading 0/91 country code
    // only when EXTRA digits are present (same rule as the old Form 1 gate).
    let local = phone.replace(/\D/g, '')
    if (local.length > 10) local = local.replace(/^(0+|91)/, '')
    if (!/^[6-9]\d{9}$/.test(local)) {
      setErr('Enter a valid 10-digit mobile number.')
      return
    }
    if (/^(\d)\1{9}$/.test(local)) {
      setErr('Please enter your real WhatsApp number.')
      return
    }

    // Anchor this attempt in time: the backend only confirms payments made
    // at/after this instant, so a stale/earlier payment can't false-confirm.
    attemptSince.current = Math.floor(Date.now() / 1000)

    // Hosted-link mode: open a blank tab NOW (inside the click) so the browser
    // doesn't block it after our async calls; we point it at the link below.
    let payWin = null
    if (!isFree && paymentLink) payWin = window.open('', '_blank')

    setStatus('paying')
    try {
      // ensure the lead exists, then go straight to payment — no slot is chosen
      // here; the team schedules the consultation after payment.
      const { phone: saved } = await api.register(cleanName, local)
      saveLead({ name: cleanName, phone: saved })
      setPixelUserData({ phone: saved }) // advanced matching for later events
      // tb_application — the real lead capture (name+phone), before Razorpay.
      // Same event_id the server sends to CAPI, so Meta deduplicates.
      trackApplication(getAppEventId())

      const slotId = null // slotless booking — confirmed without a seat hold

      // ── FREE funnel ───────────────────────────────────────────────────────
      // No payment — confirm the held seat directly and show the success card.
      if (isFree) {
        const r = await api.freeConfirm(saved)
        finish(r)
        return
      }

      // ── Hosted Razorpay page ──────────────────────────────────────────────
      // Seat is held + lead saved. Send the payer to the hosted page; the
      // webhook matches the payment back by the phone they enter and confirms
      // the booking. We poll /status so THIS page flips to "confirmed" too.
      if (paymentLink) {
        linkModeRef.current = true
        payingPhone.current = saved
        startPaymentPoll(saved) // no order id — webhook sets `paid`, poll reads it
        if (payWin) payWin.location.href = paymentLink
        else window.open(paymentLink, '_blank')
        return
      }

      // create the ₹199 order (Checkout-popup path)
      const order = await api.createOrder(saved)
      orderIdRef.current = order.orderId // → tb_purchase event_id (order_<id>)
      // order.amount is in PAISE — keep the rupee value for the Purchase event.
      paidRupeesRef.current = Number(order.amount) ? Number(order.amount) / 100 : null
      trackInitiateCheckout() // tb_initiate_checkout — Razorpay is about to open

      if (order.mock) {
        // mock mode — verify immediately (no real Razorpay)
        const r = await api.verifyPayment({ phone: saved, slotId, orderId: order.orderId })
        finish(r)
        return
      }

      const ok = await loadRazorpay()
      if (!ok) throw new Error('Could not load payment. Please try again.')
      const rzp = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.orderId,
        name: 'My Health School',
        description: '1:1 Consultation',
        prefill: { name: cleanName, contact: saved },
        // Brand accent + a dark branded backdrop behind the popup.
        theme: { color: '#6d28d9', backdrop_color: '#1e1b2e' },
        // Show a UPI block first (India-first funnel), with the other methods
        // — cards, netbanking, wallets — kept below it.
        config: {
          display: {
            blocks: {
              upi: { name: 'Pay using UPI', instruments: [{ method: 'upi' }] },
            },
            sequence: ['block.upi'],
            preferences: { show_default_blocks: true },
          },
        },
        // Payment countdown shown in Checkout — auto-closes at zero.
        // Kept in sync with the seat-hold window (HOLD_WINDOW_MINUTES).
        timeout: 600, // 10 minutes
        handler: async (resp) => {
          try {
            const r = await api.verifyPayment({
              phone: saved,
              slotId,
              orderId: resp.razorpay_order_id,
              paymentId: resp.razorpay_payment_id,
              signature: resp.razorpay_signature,
            })
            finish(r)
          } catch (e) {
            if (backToForm(e.message)) return
            setErr(e.message)
            setStatus('form')
          }
        },
        // Payer exited the Razorpay popup → free their held seat right away
        // (don't wait for the hold to expire) so others can book it. Only frees
        // a 'pending' seat, so a payment that already succeeded is never undone.
        modal: {
          ondismiss: () => {
            if (doneRef.current) return // payment already confirmed — leave it
            clearInterval(pollTimer.current)
            clearInterval(holdTimer.current)
            setSecsLeft(0)
            api.releaseSlot(saved).catch(() => {})
            // Direct pay: closing Razorpay returns to the video page; "Book"
            // reopens the payment. (Never show the details form here.)
            if (direct) { onClose(); return }
            setStatus('form')
          },
        },
      })
      rzpRef.current = rzp
      rzp.open()
      startPaymentPoll(saved, order.orderId)
    } catch (e) {
      try { payWin?.close() } catch { /* ignore */ }
      if (backToForm(e.message || 'Booking failed. Please try again.')) return
      setErr(e.message || 'Booking failed. Please try again.')
      setStatus('form')
    }
  }

  // Manual "I've paid" re-check for the hosted-link flow.
  async function recheckPayment() {
    setErr('')
    try {
      const s = await api.paymentStatus(payingPhone.current, undefined, attemptSince.current)
      if (s.paid) finish({ date: s.date, time: s.time })
      else setErr('Not confirmed yet — give it a few seconds after paying, then check again.')
    } catch {
      setErr('Could not check just now — try again in a moment.')
    }
  }

  function finish(r) {
    if (doneRef.current) return // handler + poll can both land — first one wins
    doneRef.current = true
    clearInterval(holdTimer.current)
    clearInterval(pollTimer.current)
    try { rzpRef.current?.close?.() } catch { /* ignore */ }
    setConfirmed({ date: r.date, time: r.time })
    setStatus('done') // shows the in-place Thank You overlay; pixels fire in the effect below
  }

  // Paid → full-screen Thank You on THIS page (no redirect, no extra URL).
  if (status === 'done' && !isFree) {
    return (
      <div className="ty-overlay">
        <button className="ty-overlay-close" onClick={onClose} aria-label="Close">×</button>
        <ThankYou name={name.trim()} mobile={phone} onHome={onClose} />
      </div>
    )
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="Close">×</button>

        {status === 'done' ? (
          <div className="booking-done">
            <div className="booking-tick" aria-hidden="true">✓</div>
            <h3>{isFree ? 'You’re registered' : 'Payment successful'}</h3>
            <p>
              Thank you{name.trim() ? `, ${name.trim()}` : ''}! Your 1:1 consultation
              is confirmed.
            </p>
            <p className="caption">
              Our team will contact you on WhatsApp shortly to schedule your consultation
              at a convenient time.
            </p>
            <button className="cta" onClick={onClose}>Done</button>
          </div>
        ) : status === 'failed' ? (
          <div className="booking-done booking-failed">
            <div className="booking-tick booking-cross" aria-hidden="true">✕</div>
            <h3>Payment not completed</h3>
            <p>{err || "We couldn't confirm your payment."}</p>
            <p className="caption">
              If money was deducted, it will auto-refund — or message us and we'll sort it out.
            </p>
            <div className="pay-wait-actions">
              <button className="cta" onClick={retry}>Try again</button>
              <button className="cta cta-ghost" onClick={onClose}>Close</button>
            </div>
          </div>
        ) : direct && status === 'paying' ? (
          <div className="bk2">
            <img className="bk2-logo" src="/v2/mhs-logo-green.png" alt="My Health School" />
            <h3 className="bk2-title">Opening secure payment…</h3>
            <p className="bk2-sub">₹199 · 1:1 assessment call for {name.trim()}</p>
          </div>
        ) : (
          <div className="bk2">
            <img className="bk2-logo" src="/v2/mhs-logo-green.png" alt="My Health School" />
            <h3 className="bk2-title">
              {isFree ? 'Confirm your details' : 'Confirm your details'}
            </h3>
            <p className="bk2-sub">
              We’ll use these to confirm your 1:1 assessment call after payment.
            </p>

            <label className="bk2-label">FULL NAME</label>
            <input
              className="bk2-input"
              placeholder="Your name"
              value={name}
              autoComplete="name"
              onChange={(e) => setName(e.target.value.replace(/[^A-Za-z ]/g, ''))}
            />

            <label className="bk2-label">MOBILE NUMBER</label>
            <div className="bk2-phone">
              <span className="bk2-cc">🇮🇳 +91</span>
              <input
                className="bk2-input bk2-phone-input"
                type="tel"
                inputMode="numeric"
                placeholder="9876543210"
                value={phone}
                maxLength={10}
                autoComplete="tel"
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
              />
            </div>

            {err && <p className="reg-error">{err}</p>}

            <button
              className="cta bk2-btn"
              onClick={confirmAndPay}
              disabled={!name.trim() || phone.length < 10 || status === 'paying'}
            >
              {status === 'paying' ? 'Processing…' : isFree ? 'Book My Free Slot' : 'Book Your Appointment'}
            </button>

            <p className="bk2-secure">
              <span aria-hidden="true">🔒</span> Your payment is 100% secure · Powered by Razorpay
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
