// File storage on Amazon S3 — uploaded images, GIFs, videos and call recordings.
//
// Each server's backend .env names its own bucket + keys (staging and production
// use different buckets): AWS_REGION, AWS_S3_BUCKET, AWS_ACCESS_KEY_ID,
// AWS_SECRET_ACCESS_KEY. When they're missing (local dev) s3Enabled() is false
// and callers keep the old in-database storage, so nothing breaks.
//
// The same file is copied into every backend (admin + the three funnels) so the
// funnel sites can stream the VSL video / thumbnail / testimonial images too.
import crypto from 'node:crypto'
import {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { query } from '../db.js'

const bucket = () => process.env.AWS_S3_BUCKET || ''
export const s3Enabled = () => Boolean(bucket() && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY)

let client = null
function s3() {
  if (!client) {
    // AWS_S3_ENDPOINT (optional) = an S3-compatible server, e.g. MinIO or a test mock.
    const endpoint = process.env.AWS_S3_ENDPOINT
    // requestStreamBufferSize: the SDK signs streamed bodies in chunks and refuses any
    // chunk under 8 KB but the last — a Google Drive download (Meet recordings) arrives
    // in smaller pieces, so they're gathered into 64 KB first (2026-11-23 prod fix).
    client = new S3Client({ region: process.env.AWS_REGION || 'ap-south-1', requestStreamBufferSize: 64 * 1024, ...(endpoint ? { endpoint, forcePathStyle: true } : {}) })
  }
  return client
}

const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/webm': 'webm',
}
export const extOf = (mime) => EXT[String(mime || '').toLowerCase().split(';')[0].trim()] || 'bin'

// A fresh, unguessable object key under `prefix` (e.g. "media/video").
export function newKey(prefix, ext) {
  return `${prefix}/${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.${ext}`
}

export async function s3Put(key, body, contentType, extra = {}) {
  await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType || 'application/octet-stream', ...extra }))
  return key
}

// Best-effort delete — a missing object or a network blip never fails the caller.
export async function s3Delete(key) {
  if (!key || !s3Enabled()) return
  try { await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key })) } catch (e) { console.warn('[s3] delete failed', key, e?.name || e?.message) }
}

// → { size, type, meta } or null when the object doesn't exist.
export async function s3Head(key) {
  try {
    const r = await s3().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }))
    return { size: Number(r.ContentLength || 0), type: r.ContentType || '', meta: r.Metadata || {} }
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound' || e?.name === 'NoSuchKey') return null
    throw e
  }
}

// A time-limited direct link to a PRIVATE object (call recordings) — the browser
// plays it straight from S3, so no auth header is needed on <audio src>.
export function s3SignedUrl(key, seconds = 6 * 3600) {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: bucket(), Key: key }), { expiresIn: seconds })
}

// Stream an object to the response, passing the browser's Range header through
// so <video>/<audio> can seek. Returns false when the object doesn't exist (the
// caller decides what a miss means); other S3 errors are thrown.
export async function s3Stream(req, res, key, { cache = 'public, max-age=3600', type } = {}) {
  let r
  try {
    r = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key, Range: req.headers.range || undefined }))
  } catch (e) {
    const code = e?.$metadata?.httpStatusCode
    if (code === 404 || e?.name === 'NoSuchKey') return false
    if (code === 416) { res.status(416).end(); return true }
    throw e
  }
  const headers = {
    'Content-Type': type || r.ContentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache,
  }
  if (r.ContentLength != null) headers['Content-Length'] = r.ContentLength
  if (r.ContentRange) headers['Content-Range'] = r.ContentRange
  if (r.ETag) headers.ETag = r.ETag
  res.writeHead(r.ContentRange ? 206 : 200, headers)
  if (req.method === 'HEAD') { r.Body?.destroy?.(); res.end(); return true }
  r.Body.on('error', () => res.destroy())
  res.on('close', () => r.Body.destroy?.())
  r.Body.pipe(res)
  return true
}

// ---- media table (VSL video, thumbnail, testimonial images) ----------------
// A row keeps either its bytes in `data` (old rows / local dev) or an S3 object
// in `s3_key`. Rows copied to S3 keep their DB bytes as a fallback.
export async function ensureMediaSchema() {
  await query(`ALTER TABLE media ADD COLUMN IF NOT EXISTS s3_key text`).catch(() => {})
  await query(`ALTER TABLE media ALTER COLUMN data DROP NOT NULL`).catch(() => {})
}

// Save an uploaded file (multer memory file); returns the media id.
export async function storeMedia(kind, file) {
  const mime = file.mimetype || 'application/octet-stream'
  if (s3Enabled()) {
    const key = await s3Put(newKey(`media/${kind}`, extOf(mime)), file.buffer, mime)
    const { rows } = await query(`INSERT INTO media (kind, mimetype, data, s3_key) VALUES ($1, $2, NULL, $3) RETURNING id`, [kind, mime, key])
    return rows[0].id
  }
  const { rows } = await query(`INSERT INTO media (kind, mimetype, data) VALUES ($1, $2, $3) RETURNING id`, [kind, mime, file.buffer])
  return rows[0].id
}

// Delete a media row and its S3 object.
export async function deleteMedia(id) {
  if (!id) return
  const { rows } = await query(`DELETE FROM media WHERE id = $1 RETURNING s3_key`, [id]).catch(() => ({ rows: [] }))
  if (rows[0]?.s3_key) await s3Delete(rows[0].s3_key)
}

// GET /media/:id — streams from S3 when the row lives there, else from the DB
// (with Range support either way, so <video> can stream + seek).
// Kinds that are private: never served by the public /media/:id route, only by a
// route that has checked who is asking and then passes { allowPrivate: true }
// (Query attachments — see routes/queries.js). `opts` is ignored when express
// hands this function `next` as its third argument.
const PRIVATE_KINDS = new Set(['query', 'checkin', 'chat'])
export async function serveMedia(req, res, opts) {
  const allowPrivate = Boolean(opts && typeof opts === 'object' && opts.allowPrivate === true)
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) return res.status(404).end()
  const meta = await query(`SELECT kind, mimetype, s3_key, octet_length(data) AS size FROM media WHERE id = $1`, [id])
  if (!meta.rows.length) return res.status(404).end()
  if (PRIVATE_KINDS.has(meta.rows[0].kind) && !allowPrivate) return res.status(404).end()
  const { mimetype, s3_key: key } = meta.rows[0]
  const size = Number(meta.rows[0].size || 0)

  if (key && s3Enabled()) {
    try {
      if (await s3Stream(req, res, key, { type: mimetype })) return undefined
    } catch (e) {
      // S3 unreachable — fall back to the DB copy if this row still has one.
      if (!size) throw e
      console.warn('[s3] media stream failed, serving DB copy', id, e?.name || e?.message)
    }
  }
  if (!size) return res.status(404).end()

  const range = req.headers.range
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range)
    const start = m ? parseInt(m[1], 10) : 0
    const end = m && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1
    if (start >= size || end < start) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
    const len = end - start + 1
    const chunk = await query(`SELECT substring(data from $2 for $3) AS d FROM media WHERE id = $1`, [id, start + 1, len])
    res.writeHead(206, {
      'Content-Type': mimetype,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': len,
      'Cache-Control': 'public, max-age=3600',
    })
    return res.end(chunk.rows[0].d)
  }

  const full = await query(`SELECT data FROM media WHERE id = $1`, [id])
  res.writeHead(200, {
    'Content-Type': mimetype,
    'Accept-Ranges': 'bytes',
    'Content-Length': size,
    'Cache-Control': 'public, max-age=3600',
  })
  return res.end(full.rows[0].data)
}
