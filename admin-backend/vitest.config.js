import { defineConfig, configDefaults } from 'vitest/config'

// QA (senior-qa-pro) test config.
//  • Unit tests (test/unit/**) mock the DB — no connection, no network.
//  • Integration tests (test/integration/**) drive the real Express app via
//    Supertest against an ISOLATED local test DB (vsl_test, socket-only cluster
//    under /tmp/claude/pg) — NEVER production. NODE_ENV=test makes src/index.js
//    export `app` and skip every poller / WebSocket / S3 archiver.
// Vitest isolates the module registry per file, so the unit files' db mock does
// not leak into the integration files' real connection.
export default defineConfig({
  test: {
    include: ['test/**/*.{test,spec}.{js,mjs}'],
    // Production's own tests (HC Lead Assign Agent, NADI) use Node's built-in
    // runner (`node:test`), not vitest — run them with `npm run test:node`.
    exclude: [...configDefaults.exclude, 'test/hc-agent.test.js', 'test/nadi.test.js', 'test/tata-calls.test.js'],
    environment: 'node',
    globals: false,
    testTimeout: 20000,
    reporters: ['default'],
    fileParallelism: false,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres@/vsl_test?host=/tmp/claude/pg/sock',
      // The mounted Ad Farmer sub-app reads its OWN var first (defaults to the
      // staging DB in .env) — pin it to the test DB so importing the app never
      // opens a connection to any real environment.
      ADFARMER_DATABASE_URL: 'postgresql://postgres@/vsl_test?host=/tmp/claude/pg/sock',
      DATABASE_SSL: 'false',
      ADMIN_TOKEN: 'test-admin-token-vsl',
    },
  },
})
