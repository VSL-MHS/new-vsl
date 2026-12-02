// Component tests for the primary call-to-action button.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CTAButton from './CTAButton.jsx'
import { ctaLabel } from '../content.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CTAButton', () => {
  // TC-FE-FUNNEL2-001 — renders a button carrying the shared CTA label and the id/class the pixel wiring targets.
  it('renders the CTA label with the stable id and class', () => {
    render(<CTAButton id="cta-primary" where="hero" />)
    const btn = screen.getByRole('button', { name: ctaLabel })
    expect(btn).toBeInTheDocument()
    expect(btn).toHaveAttribute('id', 'cta-primary')
    expect(btn).toHaveClass('cta')
    expect(btn).toHaveAttribute('type', 'button')
  })

  // TC-FE-FUNNEL2-002 — clicking dispatches the 'open-booking' event with the originating `where`.
  it('dispatches open-booking with the where detail on click', async () => {
    const handler = vi.fn()
    window.addEventListener('open-booking', handler)
    render(<CTAButton id="cta-final" where="final" />)

    await userEvent.click(screen.getByRole('button'))

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0][0].detail).toEqual({ where: 'final' })
    window.removeEventListener('open-booking', handler)
  })

  // TC-FE-FUNNEL2-003 — two buttons keep their distinct ids so booking/pixel targeting stays unambiguous.
  it('keeps distinct ids for multiple CTAs', () => {
    const { rerender } = render(<CTAButton id="cta-primary" where="hero" />)
    expect(document.getElementById('cta-primary')).not.toBeNull()
    rerender(<CTAButton id="cta-final" where="final" />)
    expect(document.getElementById('cta-final')).not.toBeNull()
  })
})
