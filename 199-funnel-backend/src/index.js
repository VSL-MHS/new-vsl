import express from 'express'
import cors from 'cors'
import { config } from './config.js'
import { leadsRouter } from './routes/leads.js'
import { slotsRouter } from './routes/slots.js'
import { paymentRouter, razorpayWebhook } from './routes/payment.js'
import { watiWebhook } from './routes/watiWebhook.js'
import { splAdminRouter, splPublicRouter } from './routes/splAdmin.js'
import { startHoldSweeper } from './lib/holds.js'
import { ah } from './lib/ah.js'
import { serveMedia, ensureMediaSchema } from './lib/storage.js'
import { getSettings } from './lib/settings.js'
import { parseFunnel } from './lib/funnel.js'
import { query } from './db.js'

// ============================================================
// FUNNEL BACKEND — public landing-page API (leads, config,
// testimonials, slots, payment, media). No admin routes.
// ============================================================
const app = express()
app.use(cors({ origin: config.corsOrigin }))

// Razorpay webhook needs the RAW body for signature verification, so it must
// be registered BEFORE the JSON parser.
app.post('/api/payment/webhook', express.raw({ type: '*/*' }), razorpayWebhook)

app.use(express.json())

// WATI inbound-message webhook (JSON body)
app.post('/api/wati/webhook', watiWebhook)

app.get('/health', (_req, res) => res.json({ ok: true, service: 'funnel', ts: Date.now() }))

// Serve media (VSL video, thumbnail, testimonial images) by id — streamed from
// S3 (or the DB for older rows), with Range support so <video> can seek.
ensureMediaSchema()
app.get('/media/:id', ah(serveMedia))

// public landing-page config (video, poster, booking-reveal time) — per funnel
app.get(
  '/api/config',
  ah(async (req, res) => {
    const funnel = parseFunnel(req.query.funnel)
    const s = await getSettings(['video_id', 'thumb_id', 'reveal_seconds', 'vimeo_id'], funnel)
    res.json({
      vimeoId: s.vimeo_id || null,
      videoUrl: s.video_id ? `/media/${s.video_id}` : null,
      thumbUrl: s.thumb_id ? `/media/${s.thumb_id}` : null,
      revealSeconds: s.reveal_seconds != null ? Number(s.reveal_seconds) : 900,
      paymentLink: funnel === 'free' ? null : config.razorpay.paymentLink || null,
    })
  }),
)

// public testimonials (proof cards) for the landing page — per funnel
app.get(
  '/api/testimonials',
  ah(async (req, res) => {
    const funnel = parseFunnel(req.query.funnel)
    const { rows } = await query(
      `SELECT * FROM testimonials WHERE funnel = $1 ORDER BY sort_order, id`,
      [funnel],
    )
    res.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        body: r.body,
        statBefore: r.stat_before,
        statAfter: r.stat_after,
        statText: r.stat_text,
        today: r.today,
        imageUrl: r.image_id ? `/media/${r.image_id}` : r.image_file ? `/uploads/${r.image_file}` : null,
      })),
    )
  }),
)

// SPL Webinar /admin (login + availability box settings) and its public read.
app.use('/api/spl-admin', splAdminRouter)
app.use('/api/spl', splPublicRouter)

app.use('/api/leads', leadsRouter)
app.use('/api/slots', slotsRouter)
app.use('/api/payment', paymentRouter)

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  // eslint-disable-next-line no-console
  console.error('[funnel-api] error:', err.message)
  res.status(500).json({ error: 'server error' })
})

process.on('unhandledRejection', (e) =>
  // eslint-disable-next-line no-console
  console.error('[funnel-api] unhandledRejection:', e?.message || e),
)
process.on('uncaughtException', (e) =>
  // eslint-disable-next-line no-console
  console.error('[funnel-api] uncaughtException (kept alive):', e?.message || e),
)

// Export the configured app so tests (Supertest) can drive it without binding a
// port or starting the hold sweeper. In every normal run NODE_ENV !== 'test',
// so the server starts exactly as before — this guard is inert in production.
export { app }

if (process.env.NODE_ENV !== 'test') {
  app.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(`✓ FUNNEL API on http://localhost:${config.port}  (razorpay: ${config.razorpay.mode})`)
    startHoldSweeper()
  })
}
