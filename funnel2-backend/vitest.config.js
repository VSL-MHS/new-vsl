// senior-qa-pro · funnel-backend integration tests
// Runs Supertest against the real Express app wired to an ISOLATED local test
// database (vsl_test, socket-only cluster under /tmp/claude/pg) — never the
// production tunnel on :5432. NODE_ENV=test makes src/index.js export `app`
// without binding a port or starting the hold sweeper.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.{test,spec}.{js,mjs}'],
    testTimeout: 20000,
    // One worker, no parallel files: the suites share one test DB and each
    // resets tables in beforeEach, so parallel files would race.
    fileParallelism: false,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres@/vsl_test?host=/tmp/claude/pg/sock',
      DATABASE_SSL: 'false',
      RAZORPAY_MODE: 'mock',
      RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret_vsl',
      FUNNEL_TAG: '199b',
      CORS_ORIGIN: 'http://localhost:5173',
    },
  },
})
