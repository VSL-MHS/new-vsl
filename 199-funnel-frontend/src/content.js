// ============================================================
// PAGE COPY — all editable text lives here so copy changes
// never require touching component markup.
// ============================================================

export const hero = {
  // Brand wordmark shown under the winged logo at the top of the hero.
  wordmark: 'My Health School',
  // Single warm, welcoming headline (all in the purple theme — no red accent).
  headline: 'A Golden Opportunity to Begin Your Diabetes Recovery Journey.',
  // Value-prop line shown just above the primary CTA button.
  pitch:
    'Work one-to-one with the team that has helped thousands of people regain control of their diabetes through natural food, lifestyle correction and metabolic health restoration.',
}

export const ctaLabel = 'Book 1:1 Assessment Call'

export const primaryCta = {
  // Price line under the button (₹priceWas shown struck through as the anchor).
  priceNow: '₹199',
  priceWas: '₹999',
}

export const proof = {
  heading: 'Real people. Real blood reports. Real results.',
  footer:
    'These are not exceptional cases. This is what happens when the root cause is addressed — not just the symptoms.',
  // Voomly testimonial videos, shown 3 per row in the proof section.
  videos: [
    'w0dXToDQCZWDkxIInUx4qJTTRTi2fBcj7zP1bLpYbeAOXtUBT',
    'ktCb0ERAkC3VTJEFsM3O8K1VJQcEAmKgmDa9eDBSdxi_C2EdW',
    'w5jLhhUCsgLSlZUBQKd7HwTVF8-a-QSkqD8ZcG54Pry7VxUAb',
    'p56kxnBJkNwOmUwOvRbB2cDNTV93DSbzi50SF1xTJL0_dzViV',
    '0peR3zXviBQjZAdkUQ1qOXN5VNE0f7QUTyjiARdi5OqPGWdYX',
    'etIkH7OqFijUkgUDnEoPq87AQECZAwTIkNpd0v0RdKMoOwRLB',
    'NmbaSgGGgY3Esl5nT0v5Jjh0I5mOP0NsGyK1DENFcBonI5V8Q',
    'AMvfEt6JDulR0MRFCd086ljUWEVeORLpltAeBFzneNKLYTMJH',
    'wcajEI2LGkq4mHMOFZRCI8XL8QoIXlYGV3pkFm8-fHiLYI60J',
  ],
  // `stat` renders prominently. Use `before`/`after` for the arrow form,
  // or `text` for a single-value form.
  cards: [
    {
      id: 'rajan',
      name: 'Rajan, 47 — software professional, Chennai',
      body: 'Diabetes for 8 years. Was on Metformin twice a day plus one more tablet.',
      stat: { before: '9.2', after: '5.8' },
      today: 'Today: all tablets stopped. Still eats rice. Still works long days.',
    },
    {
      id: 'meenakshi',
      name: 'Meenakshi, 52 — homemaker, Coimbatore',
      body: 'Diabetes for 11 years. Was on insulin, 20 units every night.',
      stat: { text: 'HbA1c brought down to 6.3' },
      today: 'Today: insulin stopped in 5 months.',
    },
    {
      id: 'senthil',
      name: 'Senthil, 44 — business owner, Madurai',
      body: 'Always travelling, eating outside, constant stress.',
      stat: { before: '10.8', after: '6.1' },
      today: 'Today: three tablets reduced to one.',
    },
  ],
}

export const qualify = {
  forHeading: 'This is for you if…',
  forPoints: [
    'You have been managing Type 2 diabetes for at least one year.',
    'Your tablets or insulin keep increasing, with no end in sight.',
    'You are tired of "just manage it" and want to know if reducing your sugar is actually possible.',
    'You are willing to be consistent — not looking for a shortcut.',
  ],
  notHeading: 'This is not for you if…',
  notPoints: [
    'You are looking for a magic tablet or an overnight fix.',
    'You are not willing to make small, daily changes for a few months.',
    'You believe tablets alone will solve the problem, without any lifestyle change.',
  ],
  footer:
    'We are honest about who we can help. If you are serious, we would like to speak with you.',
}

export const doctor = {
  heading: 'Who is Doctor Farmer?',
  paragraphs: [
    'Doctor Prabhakar Raj has spent 8 years working with diabetic patients across Tamil Nadu. After watching the same patients return every few months with higher and higher dosages, he began asking a different question — not "how do we manage the sugar," but "why is it high in the first place, and can we fix that?"',
    'That question led to the founding of My Health School — through which he and his team have helped over 8,000 people across Tamil Nadu work toward reducing their sugar and their tablets. Not with new drugs. With a protocol built for reversing diabetes through simple, easy lifestyle changes.',
  ],
}

export const faq = {
  heading: 'Frequently asked questions',
  items: [
    {
      q: 'My diabetes is genetic — my father and grandfather had it. Can it really be reduced?',
      a: "Genetics affect how likely you are to develop diabetes. They do not decide whether it can be reduced. Some of the strongest results we've seen are in people with 20–30 years of family history. It means you need to be more consistent — not that it's impossible.",
    },
    {
      q: "I've tried everything — diet, exercise, supplements. Nothing worked. Why is this different?",
      a: 'Because most approaches treat the symptom — the high sugar. This protocol addresses the three root causes: insulin resistance, inflammation, and a disturbed body clock. If those are never touched, the sugar always comes back. We address the root, not just the alarm.',
    },
    {
      q: "I'm a busy person. I don't have time for this.",
      a: 'Most of our people are working professionals and business owners who said the exact same thing. The daily practices take 15–20 minutes. The sessions are online. The protocol fits around your life — not the other way around.',
    },
    {
      q: 'Will I have to stop eating rice and Tamil food?',
      a: 'No. Our people still eat rice and Tamil food. What changes is the timing and structure — not the culture.',
    },
    {
      q: 'What happens on the ₹199 assessment call?',
      a: "The Doctor's senior health advisor will understand your situation — your sugar levels, your history, your daily life — and tell you honestly whether the program fits you. If it does, they explain how to start. If it doesn't, they tell you that, and your ₹199 is refunded.",
    },
  ],
}

export const finalCta = {
  heading:
    "Your body can reduce the damage. The question is whether you'll give it the chance.",
  riskLine:
    'Fully refunded if you\'re not a fit. Our team will call you within 24 hours.',
}
