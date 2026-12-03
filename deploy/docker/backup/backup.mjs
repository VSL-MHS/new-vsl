// Daily VSL DB backup — Docker version of the old server's backup.mjs (moved 2026-12-03).
// pg_dump (read-only session) → ~/vsl-db-backup/dumps (7 days) → S3 db-backups/ (SSE, 30 days).
// The DB password is passed via PG* env vars (never on the command line: the box is shared).
import { createRequire } from "node:module"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
// Settings come from the container environment (compose: admin .env + DATABASE_URL to the db container).
const req = createRequire("/backup/package.json")
const { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } = req("@aws-sdk/client-s3")
const DIR = "/backups"
const u = new URL(process.env.DATABASE_URL)
const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
  PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), PGOPTIONS: "-c default_transaction_read_only=on" }
const ts = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")
const file = path.join(DIR, `vsl_funnel-${ts}.dump`)
const t0 = Date.now()
let r = spawnSync("pg_dump", ["-Fc", "--no-owner", "--no-privileges", "-f", file + ".part"], { env, encoding: "utf8" })
if (r.status !== 0) { console.error(new Date().toISOString(), "pg_dump FAILED:", (r.stderr || "").slice(0, 500)); process.exit(1) }
fs.renameSync(file + ".part", file); fs.chmodSync(file, 0o600)
r = spawnSync("pg_restore", ["-l", file], { encoding: "utf8" })
const tables = (r.stdout || "").split("\n").filter((l) => / TABLE DATA /.test(l)).length
if (r.status !== 0 || tables < 50) { console.error(new Date().toISOString(), "dump check FAILED, tables:", tables); process.exit(1) }
const size = fs.statSync(file).size
for (const f of fs.readdirSync(DIR)) { const p = path.join(DIR, f); if (/^vsl_funnel-.*\.dump$/.test(f) && Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) fs.unlinkSync(p) }
let s3 = "skipped (no bucket)"
const Bucket = process.env.AWS_S3_BUCKET
if (Bucket) {
  const c = new S3Client({ region: process.env.AWS_REGION })
  const Key = `db-backups/${path.basename(file)}`
  await c.send(new PutObjectCommand({ Bucket, Key, Body: fs.createReadStream(file), ContentLength: size, ServerSideEncryption: "AES256", ContentType: "application/octet-stream" }))
  const old = (await c.send(new ListObjectsV2Command({ Bucket, Prefix: "db-backups/" }))).Contents || []
  const del = old.filter((o) => Date.now() - new Date(o.LastModified).getTime() > 30 * 864e5).map((o) => ({ Key: o.Key }))
  if (del.length) await c.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: del } }))
  s3 = `s3 ok (${old.length} kept, ${del.length} expired)`
}
console.log(new Date().toISOString(), "ok", path.basename(file), (size / 1e6).toFixed(1) + " MB", tables + " tables", ((Date.now() - t0) / 1000).toFixed(0) + " s", s3)
