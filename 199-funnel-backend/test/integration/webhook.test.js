// senior-qa-pro · 199-funnel-backend · Razorpay webhook signature gate (security)
// The HMAC gate is identical across the funnel backends; these assert the two
// universal security guarantees that hold regardless of funnel-ownership logic.
import { describe, test, expect, beforeEach, afterAll } from 'vitest'
import crypto from 'node:crypto'
import request from 'supertest'
import { app } from '../../src/index.js'
import { resetDb, query, closeDb } from '../helpers/db.js'

const SECRET = 'test_webhook_secret_vsl' // matches vitest.config.js env
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(raw).digest('hex')
const postWebhook = (rawBody, signature) =>
  request(app).post('/api/payment/webhook')
    .set('Content-Type', 'application/json')
    .set('x-razorpay-signature', signature)
    .send(rawBody)

beforeEach(resetDb)
afterAll(closeDb)

describe('POST /api/payment/webhook — signature gate', () => {
  test('TC-199-WH-001 a missing signature header is rejected with 400', async () => {
    const body = JSON.stringify({ event: 'payment.captured', payload: {} })
    const res = await postWebhook(body, '')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/invalid signature/i)
  })

  test('TC-199-WH-003 a tampered body with a stale signature is rejected, no payment recorded', async () => {
    const original = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_tampered', amount: 100, notes: { funnel: '199', phone: '9000012345' } } } },
    })
    const stolen = sign(original)
    const tampered = original.replace('"amount":100', '"amount":2900000')
    const res = await postWebhook(tampered, stolen)
    expect(res.status).toBe(400)
    const { rowCount } = await query('SELECT 1 FROM payments WHERE payment_id = $1', ['pay_tampered'])
    expect(rowCount).toBe(0)
  })
})
