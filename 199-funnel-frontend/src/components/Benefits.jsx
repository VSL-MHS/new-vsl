// "Why Book a 1:1 Recovery Assessment Call?" — 6 benefit cards (2-col grid).
// Ported from the MHS-121 consultation app.
const BENEFITS = [
  {
    image: '/benefit-1.jpg',
    title: 'Personalized Health Assessment',
    description: 'Understand your unique metabolic health instead of following generic advice.',
  },
  {
    image: '/benefit-2.jpg',
    title: 'Root Cause Discovery',
    description: 'Identify the lifestyle factors that may be impacting your diabetes journey.',
  },
  {
    image: '/benefit-3.jpg',
    title: 'Natural Recovery Guidance',
    description: 'Learn practical food and lifestyle changes that fit your daily routine.',
  },
  {
    image: '/benefit-4.jpg',
    title: 'Personalized Recovery Roadmap',
    description: 'Get clarity on the next steps towards better metabolic health.',
  },
  {
    image: '/benefit-5.jpg',
    title: 'One-to-One Expert Guidance',
    description: 'Speak directly with the Doctor Farmer® Team about your health concerns.',
  },
  {
    image: '/benefit-6.jpg',
    title: 'Start With Confidence',
    description: 'Take the first step with a team that has helped thousands improve their metabolic health.',
  },
]

export default function Benefits() {
  return (
    <section className="wrap benefits" id="benefits">
      <h2 className="center" data-reveal>Why Book a 1:1 Recovery Assessment Call?</h2>
      <p className="benefits-sub" data-reveal>
        A focused conversation designed to help you understand your body and take the
        first real step towards diabetes recovery.
      </p>

      <div className="benefits-grid">
        {BENEFITS.map((b) => (
          <article className="benefit-card" key={b.title} data-reveal="scale">
            <div className="benefit-img">
              <img src={b.image} alt={b.title} width={800} height={500} loading="lazy" decoding="async" />
            </div>
            <div className="benefit-body">
              <h3>{b.title}</h3>
              <p>{b.description}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
