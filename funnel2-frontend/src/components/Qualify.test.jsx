// Component tests for the "who this is for" qualify section.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import Qualify from './Qualify.jsx'
import { qualify } from '../content.js'

describe('Qualify', () => {
  // TC-FE-FUNNEL2-006 — renders both the "for you" and "not for you" headings.
  it('renders both block headings and the footer', () => {
    render(<Qualify />)
    expect(screen.getByRole('heading', { name: qualify.forHeading })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: qualify.notHeading })).toBeInTheDocument()
    expect(screen.getByText(qualify.footer)).toBeInTheDocument()
  })

  // TC-FE-FUNNEL2-007 — renders one list item per for/not point (total = forPoints + notPoints).
  it('renders every for-point and not-point as a list item', () => {
    const { container } = render(<Qualify />)
    const items = container.querySelectorAll('.qualify-list li')
    expect(items.length).toBe(qualify.forPoints.length + qualify.notPoints.length)

    qualify.forPoints.forEach((p) => expect(screen.getByText(p)).toBeInTheDocument())
    qualify.notPoints.forEach((p) => expect(screen.getByText(p)).toBeInTheDocument())
  })
})
