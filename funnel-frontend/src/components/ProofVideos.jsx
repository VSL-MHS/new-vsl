import { useEffect } from 'react'
import { proof } from '../content.js'

// Injected into each Voomly player's (open) shadow root to slim the controls:
// hide the timeline/progress bar, the in-bar play/pause + time + quality, and
// strip the blue bar background — leaving the centre play/pause button plus a
// mute + full-screen control at the bottom-right.
const PLAYER_CSS = `
  /* bottom-left play/pause button (the bar's only direct-child button) */
  [class*="controls_root"] > button,
  /* the timeline / progress bar (with its current + total time) */
  [class*="controls_root"] > [class*="progressBar_root"],
  /* the quality / settings selector */
  [class*="controls_buttons"] [class*="selectQualityWrap"] {
    display: none !important;
  }
  /* strip the blue bar background; keep only mute + full-screen, at the right */
  [class*="controls_root"] {
    background: transparent !important;
    box-shadow: none !important;
    justify-content: flex-end !important;
  }
  /* the video's skin colour is baked in as blue and ignores data-skin-color,
     so recolour the remaining blue bits to the site purple via CSS instead */
  [class*="playButton_root"] svg rect { fill: #6d28d9 !important; rx: 20px !important; ry: 20px !important; }
  [class*="controls_buttons"] { background: transparent !important; }
  [class*="volume_slider"] [class*="volume_bar"] { background: #6d28d9 !important; }
`

// Voomly testimonial videos, laid out 3 per row.
// The Voomly embed-build script scans the DOM for `.voomly-embed` divs and
// swaps each one for its player, so we (re)inject it once the grid has mounted.
export default function ProofVideos() {
  useEffect(() => {
    const s = document.createElement('script')
    s.src = 'https://embed.voomly.com/embed/embed-build.js'
    s.async = true
    document.body.appendChild(s)

    // Players mount asynchronously — poll briefly and drop our stylesheet into
    // each shadow root as it appears (once per player).
    const styled = new WeakSet()
    const inject = () => {
      document.querySelectorAll('.proof-videos .voomly-embed').forEach((host) => {
        const sr = host.shadowRoot
        if (sr && !styled.has(sr)) {
          const st = document.createElement('style')
          st.textContent = PLAYER_CSS
          sr.appendChild(st)
          styled.add(sr)
        }
      })
    }
    const iv = setInterval(inject, 400)
    const stop = setTimeout(() => clearInterval(iv), 20000)

    return () => {
      clearInterval(iv)
      clearTimeout(stop)
      s.remove()
    }
  }, [])

  return (
    <div className="proof-videos" data-reveal="scale">
      {proof.videos.map((id) => (
        <div
          key={id}
          className="voomly-embed"
          data-id={id}
          data-ratio="1.777778"
          data-type="v"
          data-skin-color="#6d28d9"
          data-shadow=""
          style={{
            width: '100%',
            aspectRatio: '1.77778 / 1',
            background:
              'linear-gradient(45deg, rgb(142, 150, 164) 0%, rgb(201, 208, 222) 100%)',
            borderRadius: '18px',
          }}
        />
      ))}
    </div>
  )
}
