import { useEffect, useRef, useState } from 'react'
import { saveLead } from '../lib/session.js'
import { openBooking } from '../lib/booking.js'

// Name + Phone card — sits where the "Is Diabetes Reversal Possible?" intro
// video used to be. Reuses the booking modal's field styles (bk2-*).
//
// Two buttons book: the "Book 1:1 Consultation" button right under the fields
// (added 2026-11-20, the user's call) and the sticky bottom "Book 1:1 Assessment
// Call". Both send the same 'open-booking' event (openBooking). This card listens
// for it, checks the fields with the SAME rules as the original booking form, and
// only then goes to payment.

// Same rules as BookingModal.confirmAndPay in the original ₹199 funnel.
// Name: letters of ANY language (Tamil vowel signs are "marks", \p{M}) plus
// space . ' - ; must start with a letter. Server accepts any non-empty name.
const NAME_RE = /^\p{L}[\p{L}\p{M} .'-]*$/u
const NAME_KEEP_RE = /[^\p{L}\p{M} .'-]/gu
export const NAME_MAX = 60

// Typing / pasting / autofill in the name box: drop digits and symbols only.
export function cleanNameInput(v) {
  return String(v || '').replace(NAME_KEEP_RE, '').slice(0, NAME_MAX)
}

// "+91 98765 43210", "919876543210", "09876543210" → "9876543210".
// Only strips a 91 / 0 prefix when there are MORE than 10 digits, so a person
// typing digit by digit is never changed under their fingers.
export function toLocalPhone(v) {
  let d = String(v || '').replace(/\D/g, '')
  if (d.length > 10) d = d.replace(/^0+/, '')
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2)
  return d.slice(0, 10)
}

export function checkLead(name, phone) {
  const cleanName = name.trim().replace(/\s+/g, ' ')
  if (!NAME_RE.test(cleanName)) {
    return { field: 'name', error: 'Please enter your name.' }
  }
  let local = phone.replace(/\D/g, '')
  if (local.length > 10) local = toLocalPhone(local)
  if (!/^[6-9]\d{9}$/.test(local)) {
    return { field: 'phone', error: 'Enter a valid 10-digit mobile number.' }
  }
  if (/^(\d)\1{9}$/.test(local)) {
    return { field: 'phone', error: 'Please enter your real WhatsApp number.' }
  }
  return { name: cleanName, phone: local }
}

// Valid details → save them as this visitor's lead and open the payment modal
// (BookingModal in direct mode: register → Razorpay order → checkout).
function goToPayment(lead) {
  saveLead(lead)
  window.dispatchEvent(new CustomEvent('spl-pay'))
}

export default function LeadDetails() {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [err, setErr] = useState('')
  const nameRef = useRef(null)
  const phoneRef = useRef(null)
  const cardRef = useRef(null)
  // The click handler is registered once, so read the latest values from a ref.
  const latest = useRef({ name, phone })
  latest.current = { name, phone }

  useEffect(() => {
    const onBook = () => {
      const r = checkLead(latest.current.name, latest.current.phone)
      if (r.error) {
        setErr(r.error)
        cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        ;(r.field === 'name' ? nameRef : phoneRef).current?.focus({ preventScroll: true })
        return // not valid → do NOT go to payment
      }
      setErr('')
      goToPayment({ name: r.name, phone: r.phone })
    }
    window.addEventListener('open-booking', onBook)
    return () => window.removeEventListener('open-booking', onBook)
  }, [])

  return (
    <div className="lead-details" id="lead-details" ref={cardRef}>
        <h2 className="lead-details-title">Enter your details</h2>

        <label className="bk2-label" htmlFor="ld-name">FULL NAME</label>
        <input
          id="ld-name"
          ref={nameRef}
          className="bk2-input"
          placeholder="Your name"
          value={name}
          autoComplete="name"
          onChange={(e) => { setName(e.target.value.replace(/[^A-Za-z ]/g, '')); setErr('') }}
        />

        <label className="bk2-label" htmlFor="ld-phone">MOBILE NUMBER</label>
        <div className="bk2-phone">
          <span className="bk2-cc">🇮🇳 +91</span>
          <input
            id="ld-phone"
            ref={phoneRef}
            className="bk2-input bk2-phone-input"
            type="tel"
            inputMode="numeric"
            placeholder="9876543210"
            value={phone}
            maxLength={10}
            autoComplete="tel"
            onChange={(e) => { setPhone(e.target.value.replace(/\D/g, '').slice(0, 10)); setErr('') }}
          />
        </div>

        {err && <p className="reg-error">{err}</p>}

        <div className="lead-details-cta">
          <button type="button" className="cta" onClick={() => openBooking('form')}>
            Book 1:1 Consultation
          </button>
        </div>
    </div>
  )
}
