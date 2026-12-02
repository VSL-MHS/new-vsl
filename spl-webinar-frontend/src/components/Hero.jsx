import { hero } from '../content.js'
import LeadDetails from './LeadDetails.jsx'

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

        {/* Master Class video removed in this copy; Name + Phone sit here instead */}
        <LeadDetails />

        <p className="hero-pitch" data-reveal>{hero.pitch}</p>

        {/* CTA button removed in this copy — only the sticky bottom button stays */}
      </div>
    </section>
  )
}
