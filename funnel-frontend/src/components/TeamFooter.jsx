import { useState } from 'react'

// Closing team banner + site footer — ported from the MHS-121 consultation app.
// The team photo lives at /public/mhs-team.webp (drop the image in there).
const LINKS = [
  { label: 'About Us', href: '/about-us' },
  { label: 'Terms & Conditions', href: '/terms-and-conditions' },
  { label: 'Privacy Policy', href: '/privacy-policy' },
  { label: 'Cancellation & Refund Policy', href: '/cancellation-policy' },
]

export default function TeamFooter() {
  const [imgOk, setImgOk] = useState(true)

  return (
    <>
      <section className="team-banner" id="team">
        <h2 className="team-heading" data-reveal>
          Our team is here to help you in your
          <br className="team-br" /> journey towards freedom from diabetes.
        </h2>

        <div className="team-photo-wrap" data-reveal="scale">
          {imgOk ? (
            <img
              src="/mhs-team.webp"
              alt="The My Health School team standing together under the brand wall"
              className="team-photo"
              width={1600}
              height={500}
              loading="lazy"
              decoding="async"
              onError={() => setImgOk(false)}
            />
          ) : (
            <div className="team-photo team-photo-missing" aria-hidden="true">
              <span>Team photo — add public/mhs-team.webp</span>
            </div>
          )}
        </div>
      </section>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <p className="footer-disclaimer">
            This site is not part of the Google website or Google Inc or Facebook website or
            Facebook Inc. This site is not endorsed by Google Inc or Facebook Inc in any way.
          </p>

          <p className="footer-copy">
            © {new Date().getFullYear()} Integfarms My Health School Pvt. Ltd. All rights reserved.
          </p>

          <nav className="footer-nav">
            {LINKS.map((l, i) => (
              <span className="footer-link-item" key={l.href}>
                <a href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>
                {i < LINKS.length - 1 && <span className="footer-dot" aria-hidden="true">·</span>}
              </span>
            ))}
          </nav>
        </div>
      </footer>
    </>
  )
}
