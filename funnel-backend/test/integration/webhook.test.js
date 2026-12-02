// senior-qa-pro · funnel-backend · Razorpay webhook signature gate (security)
// The webhook is the ONLY place money state changes from outside, so its HMAC
// signature check is the single most important assertion in this backend.
// RAZORPAY_WEBHOOK_SECRET is set in vitest.config.js, so verification is ON.
import { describe, test, expect, beforeEach, afterAll } from 'vitest'
import crypto from 'node:crypto'
import request from 'supertest'
import { app } from '../../src/index.js'
import { resetDb, query, closeDb } from '../helpers/db.js'

const SECRET = 'test_webhook_secret_vsl' // must match vitest.config.js env
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(raw).digest('hex')

// POST a raw JSON string to the webhook with a chosen signature header. The
// route reads the RAW bytes (express.raw) and HMACs them, so we must send the
// exact same bytes we signed.
const postWebhook = (rawBody, signature) =>
  request(app)
    .post('/api/payment/webhook')
    .set('Content-Type', 'application/json')
    .set('x-razorpay-signature', signature)
    .send(rawBody)

// A ₹199 "payment.captured" event tagged to a DIFFERENT funnel ('199'): once the
// signature passes, the handler recognises it isn't ours and ignores it without
// any side effects — a clean way to prove the VALID-signature path returns 200.
const otherFunnelEvent = JSON.stringify({
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_other', amount: 19900, notes: { funnel: '199' } } } },
})

beforeEach(resetDb)
afterAll(closeDb)

describe('POST /api/payment/webhook — signature gate', () => {
  test('TC-FB-WH-001 a missing signature header is rejected with 400', async () => {
    const res = await postWebhook(otherFunnelEvent, '')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/invalid signature/i)
  })

  test('TC-FB-WH-002 a correctly-signed event passes the gate (ignored: not our funnel)', async () => {
    const res = await postWebhook(otherFunnelEvent, sign(otherFunnelEvent))
    expect(res.status).toBe(200)
    expect(res.body.ignored).toMatch(/not this funnel/i)
  })

  test('TC-FB-WH-003 a tampered body with a stale-but-valid signature is rejected', async () => {
    // An attacker captures a legitimately-signed webhook, then edits the body to
    // inflate the amount / swap the phone, replaying it with the ORIGINAL
    // signature. The HMAC no longer matches the altered bytes, so the handler
    // must reject it BEFORE any DB write — no payments row, no confirmed lead.
    const originalBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_tampered', amount: 100, notes: { funnel: '199b', phone: '9000012345' } } } },
    })
    const stolenSignature = sign(originalBody)
    const tamperedBody = originalBody.replace('"amount":100', '"amount":2900000')

    const res = await postWebhook(tamperedBody, stolenSignature)

    // 1. The gate must reject it. Assert the exact 400 — this endpoint has one
    //    documented reject code for a bad signature, so the stronger contract is
    //    the exact status, not merely ">= 400".
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/invalid signature/i)
    // 2. The real guarantee: rejection happened BEFORE any INSERT, so nothing
    //    leaked into the money table. payments starts empty (beforeEach reset),
    //    so the tampered id must have exactly zero rows.
    const { rowCount } = await query('SELECT 1 FROM payments WHERE payment_id = $1', ['pay_tampered'])
    expect(rowCount).toBe(0)
  })
})
