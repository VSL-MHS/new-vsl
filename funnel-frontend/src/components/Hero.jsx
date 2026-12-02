import { hero, primaryCta } from '../content.js'
import VslVideo from './VslVideo.jsx'
import CTAButton from './CTAButton.jsx'

// SECTION 1 — centered VSL hero (logo, headline, video, pitch, CTA).
// The booking CTA sits directly below the pitch and is always visible
// (matching the MHS layout — no watch-time gate).
export default function Hero() {
  return (
    <section className="hero-vsl" id="hero">
      <div className="hero-vsl-inner">
        <div className="hero-brand" data-reveal>
          <img className="hero-logo" src="/favicon.png" alt="My Health School" />
          <span className="hero-wordmark">{hero.wordmark}</span>
        </div>

        <h1 className="hero-headline" data-reveal>
          <span className="hl-shine">{hero.headline}</span>
        </h1>

        <div className="hero-video" data-reveal="scale">
          <VslVideo />
        </div>

        <p className="hero-pitch" data-reveal>{hero.pitch}</p>

        <CTAButton id="cta-primary" where="primary" />
        <p className="cta-price">
          At just <strong>{primaryCta.priceNow}</strong>{' '}
          <s>{primaryCta.priceWas}</s>
        </p>
      </div>
    </section>
  )
}
