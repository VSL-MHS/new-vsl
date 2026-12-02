// senior-qa-pro · admin-backend · API integration (real app, isolated test DB)
// Boots the FULL admin Express app (all ~133 routes mounted) with NODE_ENV=test
// so no pollers/WS/archivers start, and drives it via Supertest against vsl_test.
// Proves: the app boots against the real schema, the public health route works,
// and the Bearer-token auth gate on /api/admin actually gates.
import { describe, test, expect, afterAll } from 'vitest'
import request from 'supertest'
import { app } from '../../src/index.js'
import { pool } from '../../src/db.js'

const ADMIN = 'test-admin-token-vsl' // matches vitest.config.js env ADMIN_TOKEN

afterAll(async () => { await pool.end() })

describe('admin-backend API', () => {
  test('TC-AB-INT-001 GET /health is public and reports the admin service up', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.service).toBe('admin')
  })

  test('TC-AB-INT-002 an /api/admin request with NO token is rejected 401', async () => {
    const res = await request(app).get('/api/admin/settings')
    expect(res.status).toBe(401)
    expect(res.body.error).toMatch(/unauthorized/i)
  })

  test('TC-AB-INT-003 an /api/admin request with a WRONG token is rejected 401', async () => {
    const res = await request(app).get('/api/admin/settings').set('Authorization', 'Bearer not-the-token')
    expect(res.status).toBe(401)
  })

  test('TC-AB-INT-004 the correct admin Bearer token is accepted and returns settings', async () => {
    const res = await request(app).get('/api/admin/settings').set('Authorization', `Bearer ${ADMIN}`)
    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('razorpayMode')
    expect(res.body).toHaveProperty('holdWindowMinutes')
  })

  test('TC-AB-INT-005 an authed DB-backed read returns a well-formed list from the test DB', async () => {
    // /wa/conversations reads wa_messages; the test DB is empty, so a correct
    // handler returns an empty array (not an error) — proves the app can reach
    // and query vsl_test end-to-end under auth.
    const res = await request(app).get('/api/admin/wa/conversations').set('Authorization', `Bearer ${ADMIN}`)
    expect(res.status).toBe(200)
    // Shape: { watiConfigured, conversations: [...] } — empty DB ⇒ empty list.
    expect(Array.isArray(res.body.conversations)).toBe(true)
    expect(res.body.conversations).toHaveLength(0)
  })
})
