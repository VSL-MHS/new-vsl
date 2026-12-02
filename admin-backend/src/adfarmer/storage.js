/* ==========================================================================
   STORAGE — two backends behind one interface.

   Files when DATABASE_URL is unset (local development: nothing to install,
   and the data stays readable in a text editor). Postgres when it is set,
   because a host like Render wipes its filesystem on every deploy, and the
   ad numbering history is the one thing that must not be wiped.

   Both store the same three documents — library, leads, spend — as whole
   values rather than normalised tables. That is a deliberate limit, not an
   oversight: the app reads and writes each document in full, so splitting
   them into relational tables would add joins without removing a single
   query. If the leads document ever outgrows this, it is the one to break
   out into rows.
   ========================================================================== */

import fs from "node:fs/promises";
import { projectDoc } from "./relational-mirror.js";
import path from "node:path";
import { skipSchemaDdl, SKIPPED_RESULT } from "../lib/schema-guard.js";

export const DOCS = ["library", "leads", "spend"];
const RETAIN_DAYS = 30;

function today() {
  return new Date().toISOString().slice(0, 10);
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/* -------------------------------------------------------------------------
   Files
   ------------------------------------------------------------------------- */

export function createFileStore({ dataDir }) {
  const backupDir = path.join(dataDir, "backups");
  const fileFor = (key) => path.join(dataDir, `${key}.json`);

  return {
    kind: "files",
    describe: () => dataDir,

    async init() {
      await fs.mkdir(backupDir, { recursive: true });
    },

    async read(key) {
      try {
        return JSON.parse(await fs.readFile(fileFor(key), "utf8"));
      } catch (err) {
        if (err.code === "ENOENT") return null;
        // A corrupt file must never be silently overwritten: park it so the
        // bad copy is still recoverable by hand, then start clean.
        const parked = path.join(backupDir, `corrupt-${key}-${stamp()}.json`);
        try {
          await fs.copyFile(fileFor(key), parked);
          console.error(`[adfarmer] ${key} unreadable, parked a copy at ${parked}`);
        } catch {}
        return null;
      }
    },

    async write(key, value, { snapshot = false } = {}) {
      const json = JSON.stringify(value, null, 2);
      // Atomic: a crash mid-write leaves the previous file intact.
      const tmp = `${fileFor(key)}.${process.pid}.tmp`;
      await fs.writeFile(tmp, json, "utf8");
      await fs.rename(tmp, fileFor(key));
      if (snapshot) await this.snapshot(key, json);
    },

    async snapshot(key, json) {
      try {
        await fs.writeFile(path.join(backupDir, `${key}-${today()}.json`), json, "utf8");
        const files = (await fs.readdir(backupDir)).filter((f) => f.startsWith(`${key}-`) && f.endsWith(".json")).sort();
        for (const stale of files.slice(0, Math.max(0, files.length - RETAIN_DAYS))) {
          await fs.rm(path.join(backupDir, stale), { force: true });
        }
      } catch (err) {
        console.error("[adfarmer] snapshot failed", err.message);
      }
    },

    /* One snapshot, read back. The list says what is there; this is what
       puts one of them back — see RESTORING in index.js. */
    async readBackup(key, day) {
      try {
        const raw = await fs.readFile(path.join(backupDir, `${key}-${day}.json`), "utf8");
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },

    async backups() {
      try {
        const files = (await fs.readdir(backupDir)).filter((f) => f.endsWith(".json")).sort().reverse();
        return Promise.all(
          files.map(async (file) => {
            const st = await fs.stat(path.join(backupDir, file));
            return { file, size: st.size, modified: st.mtime.toISOString() };
          })
        );
      } catch {
        return [];
      }
    },

    async close() {},
  };
}

/* -------------------------------------------------------------------------
   Postgres
   ------------------------------------------------------------------------- */

export async function createPgStore({ databaseUrl }) {
  const { default: pg } = await import("pg");

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    // Inside the VSL admin backend: follow the same DATABASE_SSL flag its own
    // db.js uses. The VSL databases (prod VPC Postgres, staging Lightsail, a
    // local copy) don't speak SSL; the old "SSL unless localhost" guess was
    // for Supabase and fails against them.
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : false,
    // At most 4; a smaller PGPOOL_MAX (the admin backend's own pool size) caps
    // this too — a dev Mac on the PROD tunnel sets it to 2 so local servers can't
    // eat the shared vsl_app connection limit (the 2026-11-24 outage). Prod
    // doesn't set it, so prod keeps 4.
    max: Math.min(4, Number(process.env.PGPOOL_MAX) || 4),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });

  pool.on("error", (err) => console.error("[adfarmer] idle pg client error:", err.message));
  const ro = (t, p) => pool.query(t, p); // read-only look-ups for the schema guard

  return {
    kind: "postgres",
    // For the register tables (rebuild phase 2a, register-store.js): a plain query,
    // and one dedicated connection for a transaction (BEGIN/COMMIT must share it).
    query: (text, params) => (skipSchemaDdl(text, ro) ? Promise.resolve(SKIPPED_RESULT) : pool.query(text, params)),
    async withClient(fn) {
      const c = await pool.connect();
      try { return await fn((text, params) => c.query(text, params)); } finally { c.release(); }
    },
    describe: () => {
      try {
        const u = new URL(databaseUrl);
        return `${u.hostname}${u.pathname}`;
      } catch {
        return "postgres";
      }
    },

    async init() {
      // Made by migrations now (DB phase A); runs only with RUNTIME_DDL=on.
      if (skipSchemaDdl("create table if not exists adfarmer_docs (); create table if not exists adfarmer_backups ()", ro)) return;
      await pool.query(`
        create table if not exists adfarmer_docs (
          key        text primary key,
          value      jsonb not null,
          updated_at timestamptz not null default now()
        );
        create table if not exists adfarmer_backups (
          day      date not null,
          key      text not null,
          value    jsonb not null,
          saved_at timestamptz not null default now(),
          primary key (day, key)
        );
      `);
    },

    /* One round trip carrying one number: the distance to the database with
       none of the payload. See GET /api/health. */
    async ping() {
      await pool.query("select 1");
    },

    async read(key) {
      const { rows } = await pool.query("select value from adfarmer_docs where key = $1", [key]);
      return rows.length ? rows[0].value : null;
    },

    async write(key, value, { snapshot = false } = {}) {
      await pool.query(
        `insert into adfarmer_docs (key, value, updated_at) values ($1, $2, now())
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, JSON.stringify(value)]
      );
      if (snapshot) await this.snapshot(key, JSON.stringify(value));
      // Keep the indexed af_* tables in the VSL database in step with what was
      // just saved, so the CRM (and the read API) can join ads in SQL.
      // Best-effort: a mirror failure is logged inside projectDoc, never thrown.
      await projectDoc(pool, key, value);
    },

    // One row per day per document, refreshed on each write, pruned to the
    // same 30 days the file backend keeps.
    async snapshot(key, json) {
      try {
        await pool.query(
          `insert into adfarmer_backups (day, key, value, saved_at) values (current_date, $1, $2, now())
           on conflict (day, key) do update set value = excluded.value, saved_at = now()`,
          [key, json]
        );
        await pool.query("delete from adfarmer_backups where day < current_date - $1::int", [RETAIN_DAYS]);
      } catch (err) {
        console.error("[adfarmer] snapshot failed", err.message);
      }
    },

    async readBackup(key, day) {
      const { rows } = await pool.query(
        "select value from adfarmer_backups where key = $1 and day = $2::date",
        [key, day]
      );
      if (!rows.length) return null;
      const v = rows[0].value;
      return typeof v === "string" ? JSON.parse(v) : v;
    },

    async backups() {
      /* THE DAY AS POSTGRES HAS IT, not as a browser timezone makes of it.

         `day` is a DATE, and the driver hands it over as a Date at local
         midnight. toISOString() then reads that in UTC, which in this
         timezone is the evening BEFORE — so every snapshot has been listed a
         day early since the list existed. Harmless while nothing used the
         label; the restore takes the day from it, so it is not harmless any
         more. */
      const { rows } = await pool.query(
        `select to_char(day, 'YYYY-MM-DD') as day, key, saved_at, pg_column_size(value) as size
           from adfarmer_backups order by day desc, key asc limit 90`
      );
      return rows.map((r) => ({
        file: `${r.key}-${r.day}`,
        size: Number(r.size),
        modified: new Date(r.saved_at).toISOString(),
      }));
    },

    async close() {
      await pool.end();
    },
  };
}

export async function createStore({ dataDir, databaseUrl }) {
  const store = databaseUrl ? await createPgStore({ databaseUrl }) : createFileStore({ dataDir });
  await store.init();
  return store;
}
