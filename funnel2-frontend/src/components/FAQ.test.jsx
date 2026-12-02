// Component tests for the FAQ accordion section.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import FAQ from './FAQ.jsx'
import { faq } from '../content.js'

describe('FAQ', () => {
  // TC-FE-FUNNEL2-004 — renders the section heading and one <details> entry per content item.
  it('renders the heading and every question as a details/summary entry', () => {
    const { container } = render(<FAQ />)
    expect(screen.getByRole('heading', { name: faq.heading })).toBeInTheDocument()

    const details = container.querySelectorAll('details')
    expect(details.length).toBe(faq.items.length)

    faq.items.forEach((item) => {
      expect(screen.getByText(item.q)).toBeInTheDocument()
    })
  })

  // TC-FE-FUNNEL2-005 — every question's answer text is present in the DOM.
  it('renders the answer body for each question', () => {
    render(<FAQ />)
    faq.items.forEach((item) => {
      expect(screen.getByText(item.a)).toBeInTheDocument()
    })
  })
})
