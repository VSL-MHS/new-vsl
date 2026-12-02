import { proof } from '../content.js'
import ProofVideos from './ProofVideos.jsx'

// SECTION 3 — proof, shown as a grid of Voomly testimonial videos (3 per row).
export default function ProofCards() {
  return (
    <section className="wrap" id="proof">
      <h2 className="center" data-reveal>{proof.heading}</h2>

      <ProofVideos />

      <p className="cards-footer">{proof.footer}</p>
    </section>
  )
}
