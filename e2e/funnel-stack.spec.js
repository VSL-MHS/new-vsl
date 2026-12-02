// senior-qa-pro · E2E · funnel landing page against the real booted stack.
// Proves the whole chain works together: vite-built page served on 6001, its
// /api proxy reaching funnel-backend on 8801, and that backend reading the
// isolated vsl_test DB — then the booking UI opening in a real browser.
import { test, expect } from '@playwright/test'

test.describe('funnel landing stack', () => {
  test('TC-E2E-001 the landing page renders with a call-to-action', async ({ page }) => {
    await page.goto('/')
    // The page builds and serves: at least one CTA button is present.
    await expect(page.locator('button.cta').first()).toBeVisible({ timeout: 15_000 })
  })

  test('TC-E2E-002 /api/config proxies through the browser to the backend + test DB', async ({ page }) => {
    // Same-origin request from the page context → vite proxy → funnel-backend → vsl_test.
    const res = await page.request.get('/api/config')
    expect(res.status()).toBe(200)
    const body = await res.json()
    // Default when no settings row exists in the test DB.
    expect(body.revealSeconds).toBe(900)
  })

  test('TC-E2E-003 a booking CTA opens the registration form (name + phone)', async ({ page }) => {
    await page.goto('/')
    // Open the booking modal via a CTA (the assessment pill calls openBooking directly).
    await page.getByRole('button', { name: /book/i }).first().click()
    // The modal's phone field (type=tel, placeholder "9876543210") proves the
    // registration form opened.
    await expect(page.getByPlaceholder('9876543210')).toBeVisible({ timeout: 10_000 })
  })
})
