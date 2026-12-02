// Local preview of the two squeeze sites, each with its own /watch page.
//   sh squeeze-pages/build-watch.sh   (once, and after any change to the ₹199 page)
//   node squeeze-pages/serve.js
//     mycare    (Tamil)   → http://localhost:6006/   (prod: https://mycare.myhealthschool.in)
//     myjourney (English) → http://localhost:6007/   (prod: https://myjourney.myhealthschool.in)
//
// Same layout as production:
//   /            → the squeeze page (squeeze-pages/<site>/index.html)
//   /watch       → the ₹199 video page copy (squeeze-pages/watch-build; "Book" shows the
//                  name/number form, pre-filled, before the ₹199 payment — same as consult)
//   /api/*       → the LOCAL ₹199 backend on :8803
//   other files  → the site's own files first, then the /watch page's assets
//
// ⚠ /api is REAL: the local backends use the PRODUCTION database and live
// Razorpay keys. A submitted form is a real lead; a completed payment is a real
// ₹199 charge. Only the Meta Pixel is stubbed out here (no test ad events).
const http = require('http')
const fs = require('fs')
const path = require('path')

const SITES = { 6006: 'mycare', 6007: 'myjourney' }
const WATCH = path.join(__dirname, 'watch-build')
const API = { host: '127.0.0.1', port: 8803 }
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}
const PIXEL_STUB =
  '<script>window.fbq=function(){console.log("[local preview] Pixel call blocked:",Array.prototype.slice.call(arguments))};window._fbq=window.fbq;</script>'

function inside(root, p) { return p === root || p.startsWith(root + path.sep) }

function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found') }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
    res.end(type.startsWith('text/html') ? data.toString('utf8').replace(/<head[^>]*>/i, (m) => m + PIXEL_STUB) : data)
  })
}

function proxyApi(req, res) {
  const up = http.request(
    { ...API, method: req.method, path: req.url, headers: { ...req.headers, host: req.headers.host } },
    (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) },
  )
  up.on('error', () => { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('₹199 backend (:8803) is not running') })
  req.pipe(up)
}

if (!fs.existsSync(path.join(WATCH, 'index.html'))) {
  console.error('No /watch build yet — run: sh squeeze-pages/build-watch.sh')
  process.exit(1)
}

for (const [port, site] of Object.entries(SITES)) {
  const root = path.join(__dirname, site)
  http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const p = decodeURIComponent(url.pathname)
    if (p.startsWith('/api/')) return proxyApi(req, res)
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end() }
    if (p === '/' || p === '/index.html') return sendFile(res, path.join(root, 'index.html'))
    if (p === '/watch' || p.startsWith('/watch/')) return sendFile(res, path.join(WATCH, 'index.html'))
    const own = path.normalize(path.join(root, p))
    if (inside(root, own) && fs.existsSync(own) && fs.statSync(own).isFile()) return sendFile(res, own)
    const asset = path.normalize(path.join(WATCH, p))
    if (inside(WATCH, asset) && fs.existsSync(asset) && fs.statSync(asset).isFile()) return sendFile(res, asset)
    res.writeHead(404); res.end('not found')
  }).listen(port, () => console.log(`${site.padEnd(9)} → http://localhost:${port}/   (video page: /watch)`))
}
