import { ctaLabel, primaryCta } from '../content.js'
import { openBooking } from '../lib/booking.js'

function Price({ className = '' }) {
  return (
    <p className={`cta-price ${className}`}>
      At just <strong>{primaryCta.priceNow}</strong> <s>{primaryCta.priceWas}</s>
    </p>
  )
}

// Centered "Book 1:1 Assessment Call" pill + price line (used after the
// testimonials, matching the MHS layout).
export function AssessmentCta({ where = 'mid', id = 'cta-mid' }) {
  return (
    <div className="assessment-cta">
      <button type="button" id={id} className="cta" onClick={() => openBooking(where)}>
        {ctaLabel}
      </button>
      <Price />
    </div>
  )
}

// Fixed bottom checkout bar that stays on screen as you scroll.
export function StickyCta() {
  return (
    <div className="sticky-cta">
      <div className="sticky-cta-inner">
        <button type="button" className="cta sticky-cta-btn" onClick={() => openBooking('sticky')}>
          {ctaLabel}
        </button>
        <Price className="sticky-cta-price" />
      </div>
    </div>
  )
}
