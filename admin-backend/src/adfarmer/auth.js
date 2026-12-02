/* ==========================================================================
   AUTH — a single password, because there is a single user.

   The moment this app is reachable from the internet, the ad register and the
   lead data behind it are one URL away from anyone who guesses it. So: one
   password, a signed session cookie, and a hard refusal to start listening on
   a public interface without one.

   No user table, no roles, no password reset. Those would be scaffolding for
   a problem this app does not have.
   ========================================================================== */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_DAYS = 30;
export const COOKIE = "adfarmer_session";
// Where the signing secret is kept among the documents, when there is a store.
export const SECRET_KEY = "secret";

/* -------------------------------------------------------------------------
   Signing secret

   Taken from the environment when it is set, otherwise generated once and
   kept beside the data. Persisting it means a restart or a redeploy does not
   log you out.
   ------------------------------------------------------------------------- */

/* THE SECRET HAS TO LAST AS LONG AS THE DATA DOES.

   It was kept in a file beside the data, which is right when the data IS
   files and wrong the moment it is not. On a host that hands back a fresh
   filesystem on every cold start — Render's free tier does, and spins down
   after a quarter of an hour idle — the documents came back from Postgres
   and the secret did not. A new random one was generated, every cookie
   signed with the old one stopped verifying, and the next visit was a 401
   with the figures blank behind it. Overnight, every night.

   So it is kept wherever the documents are kept, and the file is only the
   fallback for a file-backed install. ADFARMER_SECRET still wins over both:
   one value in the environment and nothing has to be persisted at all. */
export async function loadSecret(dataDir, store) {
  if (process.env.ADFARMER_SECRET) return process.env.ADFARMER_SECRET;

  if (store) {
    try {
      const kept = await store.read(SECRET_KEY);
      if (kept?.secret) return kept.secret;
    } catch (err) {
      console.warn("[adfarmer] could not read the session secret from storage", err.message);
    }
  }

  const file = path.join(dataDir, ".secret");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    // Carried into the store the first time, so this install stops depending
    // on the file surviving.
    if (existing) {
      if (store) await store.write(SECRET_KEY, { secret: existing }).catch(() => {});
      return existing;
    }
  } catch {
    // Not written yet.
  }

  const secret = crypto.randomBytes(32).toString("hex");
  let kept = false;
  if (store) {
    try {
      await store.write(SECRET_KEY, { secret });
      kept = true;
    } catch (err) {
      console.warn("[adfarmer] could not persist the session secret to storage", err.message);
    }
  }
  try {
    fs.writeFileSync(file, secret, { mode: 0o600 });
    kept = true;
  } catch (err) {
    if (!kept) console.warn("[adfarmer] could not persist the session secret to a file", err.message);
  }
  if (!kept) {
    console.warn("[adfarmer] the session secret could not be persisted anywhere; everyone will be signed out on the next restart. Set ADFARMER_SECRET.");
  }
  return secret;
}

/* -------------------------------------------------------------------------
   Tokens — stateless, so sessions survive a restart
   ------------------------------------------------------------------------- */

const b64 = (buf) => Buffer.from(buf).toString("base64url");

function sign(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

export function makeToken(secret, { now = Date.now(), days = SESSION_DAYS } = {}) {
  const payload = b64(JSON.stringify({ exp: now + days * DAY }));
  return `${payload}.${sign(payload, secret)}`;
}

/* The token's own claim, or null when it does not hold up. Separate from
   verifyToken so the expiry can be read as well as checked — a session that
   is about to lapse under someone still using it is worth renewing. */
export function readToken(token, secret, { now = Date.now() } = {}) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const [payload, mac] = token.split(".", 2);
  const expected = sign(payload, secret);
  // Compare over fixed-length digests so a wrong length can't short-circuit.
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof exp === "number" && exp > now ? { exp } : null;
  } catch {
    return null;
  }
}

export function verifyToken(token, secret, { now = Date.now() } = {}) {
  return Boolean(readToken(token, secret, { now }));
}

/* Whether a good token is old enough to be worth reissuing. Renewed once it
   is past halfway rather than on every request, so an open tab is not setting
   a cookie every fifteen minutes — and so somebody who uses this every day is
   never signed out for having used it. */
export function dueForRenewal(claim, { now = Date.now(), days = SESSION_DAYS } = {}) {
  if (!claim || typeof claim.exp !== "number") return false;
  return claim.exp - now < (days * DAY) / 2;
}

/* -------------------------------------------------------------------------
   Password check — constant time, so a wrong guess tells you nothing about
   how wrong it was.
   ------------------------------------------------------------------------- */

export function passwordMatches(supplied, actual) {
  if (typeof supplied !== "string" || typeof actual !== "string" || !actual) return false;
  const a = crypto.createHash("sha256").update(supplied).digest();
  const b = crypto.createHash("sha256").update(actual).digest();
  return crypto.timingSafeEqual(a, b);
}

/* -------------------------------------------------------------------------
   Cookies — parsed by hand rather than pulling in a dependency for one header
   ------------------------------------------------------------------------- */

export function readCookie(header, name) {
  if (!header) return null;
  for (const part of String(header).split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

/* -------------------------------------------------------------------------
   Login throttling — a single password is only as good as the number of
   guesses allowed against it.
   ------------------------------------------------------------------------- */

export function createThrottle({ max = 8, windowMs = 10 * 60 * 1000 } = {}) {
  const hits = new Map();
  return {
    check(key, now = Date.now()) {
      const rec = hits.get(key);
      if (!rec || now - rec.first > windowMs) return { allowed: true, remaining: max };
      return { allowed: rec.count < max, remaining: Math.max(0, max - rec.count), retryInMs: windowMs - (now - rec.first) };
    },
    fail(key, now = Date.now()) {
      const rec = hits.get(key);
      if (!rec || now - rec.first > windowMs) hits.set(key, { first: now, count: 1 });
      else rec.count += 1;
    },
    clear(key) {
      hits.delete(key);
    },
  };
}

/* -------------------------------------------------------------------------
   VSL admin login.

   Ad Farmer runs inside the VSL admin backend and has no login of its own:
   the admin app's bearer token is the only way in. Two shapes, exactly as
   admin-backend/src/routes/admin.js issues them — the super-admin token, or a
   signed staff token `staff.<id>.<hmac>` — checked against the same config
   values, so a token the admin login minted verifies here.
   ------------------------------------------------------------------------- */
export function verifyVslToken(token, { adminToken, staffSecret }) {
  if (!token) return false;
  if (adminToken && token === adminToken) return true;
  const m = /^staff\.(\d+)\.([a-f0-9]{32})$/.exec(token);
  if (!m || !staffSecret) return false;
  const expected = crypto.createHmac("sha256", staffSecret).update(`staff.${m[1]}`).digest("hex").slice(0, 32);
  return m[2] === expected;
}
