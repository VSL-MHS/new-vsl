// Admin-side S3 media: profile photos, the dashboard's design images / GIFs,
// call recordings, and the background jobs that copy what's still elsewhere
// (DB bytes, base64 photos, Tata-hosted recordings) into the server's bucket.
//
// Object layout in the bucket:
//   media/<kind>/…            VSL video, thumbnail, testimonial images (media table)
//   photos/u<userId>/<kind>/… profile photos (4:5 portrait + 1:1 square)
//   static/<path>             admin-frontend/public images, GIFs, videos
//   recordings/YYYY/MM/<id>.mp3  call recordings (PRIVATE — signed links only)
//   media/chat|query|checkin/…   chat + Query files, attendance selfies (PRIVATE)
//
// Retention (the user's call, 2026-11-16) — the daily 'media-retention' job:
//   attendance selfies  kept 45 days, then deleted (S3 object + media row)
//   call recordings     kept 90 days, then deleted (S3 object + the link)
//   chat / Query files + selfies live in S3 ONLY — their old DB bytes are dropped
//   once the S3 copy is verified (other media keeps its DB fallback).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { query } from '../db.js'
import { s3Enabled, s3Put, s3Delete, s3Head, s3Stream, s3SignedUrl, newKey, extOf, deleteMedia } from './storage.js'
import { tracked } from './cron-registry.js'

const PUBLIC_PREFIX = '/media/s3/'

// ---- profile photos ---------------------------------------------------------
// users.photo / photo_square hold either a public path (/media/s3/photos/…) or,
// for older rows and local dev, the data:image URL itself. Both work as <img src>.
const isS3Path = (v) => typeof v === 'string' && v.startsWith(PUBLIC_PREFIX)
const keyOfPath = (v) => (isS3Path(v) ? v.slice(PUBLIC_PREFIX.length) : null)

function decodeDataUrl(v) {
  const m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(String(v || ''))
  return m ? { mime: m[1], buf: Buffer.from(m[2], 'base64') } : null
}

// A validated data URL → what to store in the users row. Uploads to S3 when the
// server has a bucket; otherwise (local dev) keeps the data URL as before.
export async function photoToStored(userId, kind, photo) {
  if (!photo || !s3Enabled()) return photo
  const d = decodeDataUrl(photo)
  if (!d) return photo
  const key = newKey(`photos/u${userId}/${kind}`, extOf(d.mime))
  await s3Put(key, d.buf, d.mime, { CacheControl: 'public, max-age=31536000, immutable' })
  return PUBLIC_PREFIX + key
}

// Delete replaced photo objects (old values that are no longer on the row).
export async function dropReplacedPhotos(oldValues, keepValues = []) {
  const keep = new Set(keepValues.filter(Boolean))
  for (const v of oldValues) {
    if (isS3Path(v) && !keep.has(v)) await s3Delete(keyOfPath(v))
  }
}

// ---- public objects: GET /media/s3/<key> -------------------------------------
// Only photos/ and static/ are public. Recordings are never served here.
const here = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_PUBLIC = path.resolve(here, '../../../admin-frontend/public')
const STATIC_EXT = /\.(png|jpe?g|webp|gif|svg|mp4|webm|mp3)$/i
const STATIC_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg',
}
const typeOfFile = (p) => STATIC_TYPES[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream'

// "frames/place-1.png" → its file inside admin-frontend/public, or null.
function localStaticFile(rel) {
  if (!rel || rel.includes('..') || !/^[\w .\-/]+$/.test(rel) || !STATIC_EXT.test(rel)) return null
  const file = path.resolve(FRONTEND_PUBLIC, rel)
  if (!file.startsWith(FRONTEND_PUBLIC + path.sep)) return null
  try { return fs.statSync(file).isFile() ? file : null } catch { return null }
}

const STATIC_CACHE = 'public, max-age=86400'
export async function servePublicS3(req, res) {
  const key = String(req.params[0] || '')
  if (key.startsWith('photos/') && /^[\w./-]+$/.test(key) && !key.includes('..')) {
    if (s3Enabled() && await s3Stream(req, res, key, { cache: 'public, max-age=31536000, immutable' })) return undefined
    return res.status(404).end()
  }
  if (key.startsWith('static/')) {
    const rel = key.slice('static/'.length)
    const file = localStaticFile(rel)
    if (s3Enabled()) {
      try {
        if (await s3Stream(req, res, key, { cache: STATIC_CACHE, type: typeOfFile(rel) })) return undefined
      } catch (e) { console.warn('[s3] static stream failed, serving local copy', rel, e?.name || e?.message) }
      // Not in the bucket yet — copy it up for next time, serve the local file now.
      if (file) uploadStatic(rel, file).catch((e) => console.warn('[s3] static upload failed', rel, e?.message))
    }
    if (file) return res.sendFile(file, { headers: { 'Cache-Control': STATIC_CACHE } })
  }
  return res.status(404).end()
}

const sha1File = (file) => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')
async function uploadStatic(rel, file, sha = sha1File(file)) {
  await s3Put(`static/${rel}`, fs.readFileSync(file), typeOfFile(rel), { CacheControl: STATIC_CACHE, Metadata: { sha1: sha } })
}

// Copy every image / GIF / video in admin-frontend/public to static/ — new or
// changed files only (compared by content hash), so restarts are cheap.
export async function syncStaticAssets() {
  if (!s3Enabled() || !fs.existsSync(FRONTEND_PUBLIC)) return { uploaded: 0, checked: 0 }
  const files = []
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.') || d.name.startsWith('__')) continue
      const p = path.join(dir, d.name)
      if (d.isDirectory()) walk(p)
      else if (STATIC_EXT.test(d.name)) files.push(path.relative(FRONTEND_PUBLIC, p).split(path.sep).join('/'))
    }
  }
  walk(FRONTEND_PUBLIC)
  let uploaded = 0
  for (const rel of files) {
    if (!localStaticFile(rel)) continue
    const file = path.join(FRONTEND_PUBLIC, rel)
    const sha = sha1File(file)
    const head = await s3Head(`static/${rel}`)
    if (head && head.meta?.sha1 === sha) continue
    await uploadStatic(rel, file, sha)
    uploaded++
  }
  return { uploaded, checked: files.length }
}

// ---- call recordings --------------------------------------------------------
export async function ensureRecordingSchema() {
  await query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS recording_s3_key text`).catch(() => {})
  await query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS recording_s3_tries smallint NOT NULL DEFAULT 0`).catch(() => {})
  await query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS recording_s3_tried_at timestamptz`).catch(() => {})
}

// Rows from a query that selected c.recording_url + c.recording_s3_key: point
// recording_url at a signed S3 link (valid 6 h) when the recording has been
// copied, and drop the internal key from the response.
export async function signRecordings(rows) {
  if (!Array.isArray(rows)) return rows
  const on = s3Enabled()
  await Promise.all(rows.map(async (r) => {
    if (!r || !('recording_s3_key' in r)) return
    const key = r.recording_s3_key
    delete r.recording_s3_key
    if (key && on) {
      try { r.recording_url = await s3SignedUrl(key) } catch { /* keep the original link */ }
    }
  }))
  return rows
}

// Mock / placeholder links never hold real audio.
const REAL_RECORDING = `recording_url ~ '^https?://' AND recording_url NOT LIKE 'https://example.com/%' AND recording_url NOT LIKE '%/mock_%'`
const MAX_TRIES = 6

function looksLikeAudio(buf, type) {
  if (!buf.length) return false
  if (/^audio\//i.test(type || '')) return true
  // MP3: "ID3" tag or an MPEG frame sync; WAV: "RIFF".
  return buf.slice(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    || buf.slice(0, 4).toString('latin1') === 'RIFF'
}

async function archiveOne(c) {
  try {
    const res = await fetch(c.recording_url, { signal: AbortSignal.timeout(60000) })
    const buf = Buffer.from(await res.arrayBuffer())
    const type = String(res.headers.get('content-type') || '').split(',')[0].trim()
    if (!res.ok || !looksLikeAudio(buf, type)) throw new Error(`HTTP ${res.status}, ${buf.length} bytes, ${type || 'no type'}`)
    const mime = /wav/i.test(type) || buf.slice(0, 4).toString('latin1') === 'RIFF' ? 'audio/wav' : 'audio/mpeg'
    const d = new Date(c.created_at || Date.now())
    const key = `recordings/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${c.id}.${extOf(mime)}`
    await s3Put(key, buf, mime)
    // Only if the link didn't change meanwhile (a newer recording resets the key).
    await query(`UPDATE calls SET recording_s3_key = $2 WHERE id = $1 AND recording_url = $3`, [c.id, key, c.recording_url])
    return true
  } catch (e) {
    await query(`UPDATE calls SET recording_s3_tries = recording_s3_tries + 1, recording_s3_tried_at = now() WHERE id = $1`, [c.id]).catch(() => {})
    if (c.recording_s3_tries + 1 >= MAX_TRIES) console.warn('[s3] recording copy gave up', c.id, e?.message)
    return false
  }
}

// Copy recordings that are still only on the telephony provider into S3.
// Newest first; at most `limit` per run, 4 downloads at a time. A failed copy
// (e.g. the provider hasn't finished the file yet) waits 10 min × tries before
// the next attempt, and gives up after MAX_TRIES.
async function archiveRecordings(limit = 200) {
  const { rows } = await query(
    `SELECT id, recording_url, created_at, recording_s3_tries FROM calls
      WHERE recording_s3_key IS NULL AND recording_s3_tries < ${MAX_TRIES} AND ${REAL_RECORDING}
        AND created_at > now() - interval '${RECORDING_DAYS} days'
        AND (recording_s3_tried_at IS NULL OR recording_s3_tried_at < now() - recording_s3_tries * interval '10 minutes')
      ORDER BY created_at DESC LIMIT $1`, [limit])
  let ok = 0
  for (let i = 0; i < rows.length; i += 4) {
    const res = await Promise.all(rows.slice(i, i + 4).map(archiveOne))
    ok += res.filter(Boolean).length
  }
  return { candidates: rows.length, copied: ok }
}

// ---- one-time copies of what's stored in the database ---------------------
// media rows with bytes but no S3 object → upload (the DB bytes stay as a fallback).
async function archiveMediaRows(kinds = null) {
  const { rows } = kinds
    ? await query(`SELECT id FROM media WHERE s3_key IS NULL AND data IS NOT NULL AND kind = ANY($1) ORDER BY id`, [kinds])
    : await query(`SELECT id FROM media WHERE s3_key IS NULL AND data IS NOT NULL ORDER BY id`)
  let copied = 0
  for (const { id } of rows) {
    const { rows: [m] } = await query(`SELECT id, kind, mimetype, data FROM media WHERE id = $1 AND s3_key IS NULL`, [id])
    if (!m?.data) continue
    const key = newKey(`media/${m.kind || 'file'}`, extOf(m.mimetype))
    await s3Put(key, m.data, m.mimetype)
    const head = await s3Head(key)
    if (!head || head.size !== m.data.length) { await s3Delete(key); continue }
    await query(`UPDATE media SET s3_key = $2 WHERE id = $1 AND s3_key IS NULL`, [id, key])
    copied++
  }
  return { copied }
}

// base64 photos in users → S3 paths.
async function archiveUserPhotos() {
  const { rows } = await query(`SELECT id, photo, photo_square FROM users WHERE photo LIKE 'data:%' OR photo_square LIKE 'data:%'`)
  let copied = 0
  for (const u of rows) {
    for (const [col, kind] of [['photo', 'portrait'], ['photo_square', 'square']]) {
      const v = u[col]
      if (!v || !v.startsWith('data:')) continue
      const stored = await photoToStored(u.id, kind, v)
      if (stored === v) continue
      // Guarded on the old value so a photo changed meanwhile isn't overwritten.
      const r = await query(`UPDATE users SET ${col} = $2 WHERE id = $1 AND ${col} = $3`, [u.id, stored, v])
      if (r.rowCount) copied++
      else await s3Delete(keyOfPath(stored))
    }
  }
  return { copied }
}

// ---- retention + S3-only files (the user's call, 2026-11-16) ---------------
export const CHECKIN_PHOTO_DAYS = 45
export const RECORDING_DAYS = 90
// Kinds whose bytes must live in S3 only, never in the database.
const S3_ONLY_KINDS = ['chat', 'query', 'checkin']
const BATCH = 500

// Attendance selfies older than 45 days: unlink them from staff_checkins, then
// delete the media row + its S3 object. Keyed on the media row's own upload
// time, so a selfie whose check-in insert failed (an orphan) goes too.
async function purgeCheckinPhotos() {
  const hasCheckins = (await query(`SELECT to_regclass('public.staff_checkins') IS NOT NULL AS ok`)).rows[0]?.ok
  let deleted = 0
  for (;;) {
    const { rows } = await query(
      `SELECT id FROM media WHERE kind = 'checkin' AND created_at < now() - interval '${CHECKIN_PHOTO_DAYS} days'
        ORDER BY id LIMIT ${BATCH}`)
    if (!rows.length) break
    const ids = rows.map((r) => Number(r.id))
    if (hasCheckins) await query(`UPDATE staff_checkins SET photo_id = NULL WHERE photo_id = ANY($1::bigint[])`, [ids])
    for (const id of ids) { await deleteMedia(id); deleted++ }
    if (rows.length < BATCH) break
  }
  return deleted
}

// Recordings older than 90 days: delete the S3 copy and clear the link (the
// provider's link too — the recording is gone from the app). The copy job and
// the Smartflo backfill both skip calls this old, so nothing brings it back.
async function purgeOldRecordings() {
  let purged = 0
  for (;;) {
    const { rows } = await query(
      `SELECT id, recording_s3_key FROM calls
        WHERE created_at < now() - interval '${RECORDING_DAYS} days'
          AND (recording_s3_key IS NOT NULL OR COALESCE(recording_url, '') <> '')
        ORDER BY created_at LIMIT ${BATCH}`)
    if (!rows.length) break
    for (const r of rows) if (r.recording_s3_key) await s3Delete(r.recording_s3_key)
    const { rowCount } = await query(
      `UPDATE calls SET recording_url = NULL, recording_s3_key = NULL WHERE id = ANY($1::bigint[])`,
      [rows.map((r) => r.id)])
    purged += rowCount
    if (rows.length < BATCH) break
  }
  return purged
}

// Chat / Query files and selfies already in S3 that still carry their bytes in
// the database: drop the DB copy once S3 holds an object of the same size.
async function dropDbBytes() {
  const { rows } = await query(
    `SELECT id, s3_key, octet_length(data) AS size FROM media
      WHERE kind = ANY($1) AND s3_key IS NOT NULL AND data IS NOT NULL ORDER BY id`, [S3_ONLY_KINDS])
  let dropped = 0
  for (const m of rows) {
    const head = await s3Head(m.s3_key).catch(() => null)
    if (!head || head.size !== Number(m.size)) continue
    const r = await query(`UPDATE media SET data = NULL WHERE id = $1 AND s3_key = $2`, [m.id, m.s3_key])
    dropped += r.rowCount
  }
  return dropped
}

// One retention pass. Old selfies go first (no point copying what is deleted),
// then any S3-only file still only in the DB is copied, then its DB bytes dropped.
// Deleting is permanent, so the pass only runs where ENABLE_MEDIA_RETENTION=true
// is set by hand (2026-11-16: shipped OFF until the user says to switch it on).
export const mediaRetentionOn = () => s3Enabled() && process.env.ENABLE_MEDIA_RETENTION === 'true'
async function retentionPass() {
  if (!s3Enabled()) return 'No bucket configured'
  if (!mediaRetentionOn()) return 'Switched off — set ENABLE_MEDIA_RETENTION=true to run it'
  const photos = await purgeCheckinPhotos()
  const copied = (await archiveMediaRows(S3_ONLY_KINDS)).copied
  const dropped = await dropDbBytes()
  const recordings = await purgeOldRecordings()
  const note = `${photos} selfie(s) over ${CHECKIN_PHOTO_DAYS} days deleted · ${recordings} recording(s) over ${RECORDING_DAYS} days deleted · `
    + `${copied} file(s) copied to S3 · ${dropped} DB copy(ies) dropped`
  console.log('[s3] retention', note)
  return { note, counts: { photos, recordings, copied, dropped } }
}
const scheduledRetention = tracked('media-retention', () => retentionPass())
export const runMediaRetention = () => retentionPass()

// Started from index.js: once 10 minutes after boot, then every 24 hours.
export function startMediaRetention() {
  if (!mediaRetentionOn()) return
  setTimeout(() => {
    scheduledRetention()
    setInterval(() => scheduledRetention(), 24 * 60 * 60 * 1000).unref()
  }, 10 * 60 * 1000).unref()
}

// ---- scheduler --------------------------------------------------------------
let running = false
// Returns a short note for Developer → Cron Jobs. `rethrow` lets the timed passes
// (tracked below) record a failure; the after-hangup pass keeps swallowing it.
async function runOnce(first, { rethrow = false } = {}) {
  if (!s3Enabled()) return 'No bucket configured'
  if (running) return 'Skipped — a copy pass was already running'
  running = true
  let copied = 0
  try {
    if (first) {
      const media = await archiveMediaRows().catch((e) => ({ error: e.message }))
      const photos = await archiveUserPhotos().catch((e) => ({ error: e.message }))
      const statics = await syncStaticAssets().catch((e) => ({ error: e.message }))
      console.log('[s3] startup copy', JSON.stringify({ media, photos, static: statics }))
    }
    // Keep going while there's a backlog (first run after deploy: ~4k recordings).
    for (;;) {
      const r = await archiveRecordings(200)
      copied += r.copied || 0
      if (r.candidates) console.log('[s3] recordings', JSON.stringify(r))
      if (r.candidates < 200 || r.copied === 0) break
    }
    return `${copied} recording(s) copied${first ? ' (plus the start-up copy)' : ''}`
  } catch (e) {
    console.warn('[s3] archive run failed', e?.message)
    if (rethrow) throw e
    return 'Failed'
  } finally {
    running = false
  }
}
// The 2-minute passes, timed in Developer → Cron Jobs (index.js defines 's3-archive').
const scheduledPass = tracked('s3-archive', (first) => runOnce(first, { rethrow: true }))

// Run one copy pass now (first = also the one-time DB / photo / static copies).
export const runS3Archive = (first = false) => runOnce(first)

// Started from index.js. Waits 2 min after boot (past the deploy health checks),
// then copies the backlog and checks for new recordings every 2 minutes.
export function startS3Archiver() {
  if (!s3Enabled()) { console.log('[s3] no bucket configured — files stay in the database'); return }
  console.log(`[s3] storing files in bucket ${process.env.AWS_S3_BUCKET}`)
  setTimeout(() => {
    scheduledPass(true)
    setInterval(() => scheduledPass(false), 2 * 60 * 1000).unref()
  }, 2 * 60 * 1000).unref()
}

// After a hangup: copy this call's recording soon, without waiting for the timer.
export function archiveRecordingSoon() {
  if (!s3Enabled()) return
  setTimeout(() => runOnce(false), 20000).unref()
}
