import pg from 'pg'
import { config } from './config.js'
import { skipSchemaDdl, SKIPPED_RESULT } from './lib/schema-guard.js'

// Keep DATE columns (OID 1082) as raw 'YYYY-MM-DD' strings instead of letting
// pg build a local-midnight Date — that avoids a timezone day-shift when the
// value is serialized back to the client.
pg.types.setTypeParser(1082, (v) => v)

// Single shared connection pool. The browser never touches this — only the API.
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  // Resilience for a remote DB behind cloud NAT/firewalls: keep idle TCP
  // connections warm so they aren't silently severed mid-idle — the usual cause
  // of the intermittent ECONNRESET / EHOSTUNREACH we were seeing. Plus bounded
  // waits so a slow/unreachable host fails fast instead of hanging a request.
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  max: Number(process.env.PGPOOL_MAX) || 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  // JIT off for this app's sessions (2026-11-19). Postgres JIT-compiles any query
  // it guesses is big (jit_above_cost 100000); for this app's screens the compile
  // IS the slow part — measured read-only on the live data: the Unassigned list
  // spent 1,132 of 1,223 ms compiling, 17 ms with JIT off; the Leaderboard 126 ms of
  // 340. Every screen measured ran faster without it. PG_JIT=on brings it back.
  ...(process.env.PG_JIT === 'on' ? {} : { options: '-c jit=off' }),
})

pool.on('error', (err) => {
  // An idle client dropped its connection. The pool discards it and makes a new
  // one on the next query — log, never crash.
  // eslint-disable-next-line no-console
  console.error('[db] idle client error (recovered):', err.message)
})

// Connection-ESTABLISHMENT failures only — these mean the query never reached
// the server, so retrying is safe (no risk of double-applying a write). We do
// NOT retry mid-statement resets, to keep payments/bookings exactly-once.
// The last two cover the shared DB box's connection ceiling being briefly
// maxed out by another tenant app (not a VSL bug) — Postgres refuses the new
// connection outright rather than resetting an established one, so it's the
// same "never reached the server" case and safe to retry the same way.
const RETRYABLE = /EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout exceeded when trying to connect|too many clients already|remaining connection slots are reserved/i

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Shared query helper that rides out transient CONNECTION-establishment blips so
// a single dropped link doesn't surface as a failed request (or a half-written
// sheet sync). The SSH tunnel to the prod DB occasionally drops for a few seconds
// while it reconnects; we retry with capped exponential backoff for up to ~15s so
// that window shows up as a slightly slow request instead of a "loading" failure.
// Only RETRYABLE (never-reached-the-server) errors are retried — mid-statement
// resets are re-thrown immediately, keeping payments/bookings exactly-once.
const DB_MAX_ATTEMPTS = Number(process.env.PGQUERY_RETRIES) || 8
export async function query(text, params) {
  // Tables/columns/indexes are made by migrations, not by the running server.
  if (skipSchemaDdl(text, (t, p) => pool.query(t, p))) return SKIPPED_RESULT
  let lastErr
  for (let attempt = 1; attempt <= DB_MAX_ATTEMPTS; attempt++) {
    try {
      return await pool.query(text, params)
    } catch (e) {
      lastErr = e
      if (attempt === DB_MAX_ATTEMPTS || !RETRYABLE.test(e.message || '')) throw e
      // 0.5s, 1s, 2s, then capped at 3s → ~15s total across the attempts.
      const backoff = Math.min(3000, 500 * 2 ** (attempt - 1))
      // eslint-disable-next-line no-console
      console.error(`[db] transient connect error — retry ${attempt}/${DB_MAX_ATTEMPTS - 1} in ${backoff}ms:`, e.message)
      await sleep(backoff)
    }
  }
  throw lastErr
}
