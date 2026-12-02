import { useState } from 'react'

// "Is Diabetes Reversal Possible?" intro video — click-to-play Vimeo embed with
// the "Their Life Changed" poster. Added below the hero; it does not touch the
// main VSL player or its watch-time gating.
const INTRO_VIDEO_ID = '1202803225'
const INTRO_POSTER = '/intro-poster.jpg'

export default function IntroVideo() {
  const [playing, setPlaying] = useState(false)

  return (
    <section className="wrap intro-video-section" id="intro-video">
      <h2 className="center" data-reveal>Is Diabetes Reversal Possible?</h2>

      <div className="intro-video-frame" data-reveal="scale">
        {playing ? (
          <iframe
            title="Is Diabetes Reversal Possible — My Health School"
            src={`https://player.vimeo.com/video/${INTRO_VIDEO_ID}?autoplay=1&playsinline=1&dnt=1`}
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <button
            type="button"
            className="intro-video-poster"
            onClick={() => setPlaying(true)}
            aria-label="Play introduction video"
          >
            <img src={INTRO_POSTER} alt="Is Diabetes Reversal Possible — My Health School" loading="lazy" />
            <span className="intro-video-play" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
            </span>
            <span className="intro-video-label">WATCH THIS VIDEO FIRST</span>
          </button>
        )}
      </div>

      <p className="intro-video-sub" data-reveal>
        Thousands of people believed they had to live with diabetes forever… until they
        changed the way they ate, lived and cared for their metabolism.
      </p>
      <p className="intro-video-note" data-reveal>
        Their transformation stories may inspire your own recovery journey.
      </p>
    </section>
  )
}
