# QA — how to run everything (senior-qa-pro)

All of this is **local**. Nothing here is committed or deployed. No test ever
touches production: the prod tunnel on `127.0.0.1:5432` is live PROD and is
**never** used by tests.

## Coverage at a glance (all 9 code apps)

| App | Runner | Tests | DB |
|---|---|---|---|
| aibot-backend | pytest | **1028** passed, 40 skipped | mocked in-suite |
| admin-backend | vitest (+supertest) | **20** (15 unit + 5 integration) | unit mocked / integration `vsl_test` |
| funnel-backend | vitest + supertest | **11** | real `vsl_test` |
| 199-funnel-backend | vitest + supertest | **10** | real `vsl_test` |
| funnel2-backend | vitest + supertest | **10** | real `vsl_test` |
| admin-frontend | vitest + jsdom + RTL | **17** | none (jsdom) |
| funnel-frontend | vitest + jsdom + RTL | **7** | none |
| 199-funnel-frontend | vitest + jsdom + RTL | **7** | none |
| funnel2-frontend | vitest + jsdom + RTL | **7** | none |
| funnel stack (E2E) | @playwright/test (chromium) | 3 | real `vsl_test` |

**1117 automated tests passing** + 3 E2E.

## The isolated test database (`vsl_test`)

Integration + E2E tests need a local Postgres cluster that is **not** production.
It was built from a **schema-only** dump of prod (DDL only, zero rows).

```bash
# start a throwaway, socket-only cluster (never binds :5432)
export LANG=C LC_ALL=C
PGROOT=/tmp/claude/pg; PGHOME=/opt/homebrew/opt/postgresql@16
"$PGHOME/bin/initdb" -D "$PGROOT/data" -U postgres --auth=trust --locale=C -E UTF8
"$PGHOME/bin/pg_ctl" -D "$PGROOT/data" -o "-c listen_addresses='' -c unix_socket_directories=$PGROOT/sock -c shared_memory_type=mmap -c fsync=off" -l "$PGROOT/server.log" start
"$PGHOME/bin/psql" -h "$PGROOT/sock" -U postgres -c "CREATE DATABASE vsl_test;"
# load schema (read-only dump from prod, no data)
"$PGHOME/bin/pg_dump" --schema-only --no-owner --no-privileges "$PROD_DATABASE_URL" > /tmp/claude/pg/prod-schema.sql
"$PGHOME/bin/psql" -h "$PGROOT/sock" -U postgres -d vsl_test -f /tmp/claude/pg/prod-schema.sql
```

Connection string used by the tests:
`postgresql://postgres@/vsl_test?host=/tmp/claude/pg/sock`

> On this sandboxed machine, Postgres and any client that connects to its socket
> must run outside the command sandbox (SysV shm + socket connect are blocked).

## Run the suites

```bash
# aibot (needs its venv)
cd aibot-backend && .venv/bin/pytest -q

# backends (need vsl_test running)
cd admin-backend && npm test
cd funnel-backend && npm test
cd 199-funnel-backend && npm test
cd funnel2-backend && npm test

# frontends (no DB)
cd admin-frontend && npm test
cd funnel-frontend && npm test
cd 199-funnel-frontend && npm test
cd funnel2-frontend && npm test

# E2E (boots funnel-backend:8801 + funnel-frontend:6001 + chromium; needs vsl_test)
PLAYWRIGHT_BROWSERS_PATH=/tmp/claude/ms-playwright \
NODE_PATH=admin-backend/node_modules \
admin-backend/node_modules/.bin/playwright test -c e2e/playwright.config.js
```

## Git gate

`.git/hooks/pre-push` runs the **fast, DB-free** suites (admin unit + 4 frontend
component suites) and blocks the push on failure. It skips cleanly in deploy
worktrees. Bypass: `git push --no-verify`.

Integration / aibot / E2E are **not** in the pre-push gate (they need the test
DB / venv / chromium) — run them on demand or wire them into CI with a
provisioned test DB.

## Workbook & manifest

- `qa/Functionality_Test_Cases.xlsx` — page/card-wise test cases, statuses, coverage, release readiness.
- `qa/qa-manifest.json` — approved categories/tools, per-app suite counts, baseline, pending decisions, approval history.
- Regenerate the workbook: `NODE_PATH=admin-backend/node_modules node qa/generate-workbook.cjs`

## App-code changes (non-behavioral)

The four backends' `src/index.js` now `export { app }` and guard `listen` + all
startup side-effects behind `if (process.env.NODE_ENV !== 'test')`, so Supertest
can import the app without binding a port or starting pollers. `NODE_ENV` is
never `'test'` in production, so startup there is unchanged.
