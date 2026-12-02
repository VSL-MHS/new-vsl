// senior-qa-pro · end-to-end stack test (funnel landing page)
// Boots the REAL funnel stack — funnel-backend (on 8801, pointed at the isolated
// vsl_test DB) and the funnel-frontend vite dev server (6001, which proxies /api
// and /media to 8801) — then drives a real Chromium browser against it.
//
// Run with:
//   PLAYWRIGHT_BROWSERS_PATH=/tmp/claude/ms-playwright \
//   NODE_PATH=../admin-backend/node_modules \
//   ../admin-backend/node_modules/.bin/playwright test -c e2e/playwright.config.js
//
// @playwright/test is resolved from admin-backend/node_modules (via NODE_PATH),
// so no extra install is needed. The whole run must be un-sandboxed because the
// dev servers bind TCP ports.
import { defineConfig, devices } from '@playwright/test'

const TEST_DB = 'postgresql://postgres@/vsl_test?host=/tmp/claude/pg/sock'

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:6001',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Funnel API on 8801, wired to the isolated test DB (NOT production).
      command: 'node src/index.js',
      cwd: '../funnel-backend',
      url: 'http://localhost:8801/health',
      reuseExistingServer: true,
      timeout: 60_000,
      env: {
        PORT: '8801',
        NODE_ENV: 'development', // must NOT be 'test' here — we WANT it to listen
        DATABASE_URL: TEST_DB,
        DATABASE_SSL: 'false',
        RAZORPAY_MODE: 'mock',
        CORS_ORIGIN: 'http://localhost:6001',
      },
    },
    {
      // Funnel landing page on 6001 (vite proxies /api → 8801).
      command: './node_modules/.bin/vite --port 6001 --host',
      cwd: '../funnel-frontend',
      url: 'http://localhost:6001',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
})
