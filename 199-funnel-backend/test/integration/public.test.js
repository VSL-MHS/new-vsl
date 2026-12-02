// senior-qa-pro · funnel-backend · public landing-page endpoints (real DB)
// Drives the real Express app via Supertest against the isolated vsl_test DB.
import { describe, test, expect, beforeEach, afterAll } from 'vitest'
import request from 'supertest'
import { app } from '../../src/index.js'
import { resetDb, query, closeDb } from '../helpers/db.js'

beforeEach(resetDb)
afterAll(closeDb)

describe('funnel public API', () => {
  test('TC-199-PUB-001 GET /health reports the funnel service up', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.service).toBe('funnel')
  })

  test('TC-199-PUB-002 GET /api/config returns defaults when no settings rows exist', async () => {
    const res = await request(app).get('/api/config')
    expect(res.status).toBe(200)
    // reveal defaults to 900s, no media configured → null urls
    expect(res.body.revealSeconds).toBe(900)
    expect(res.body.videoUrl).toBeNull()
  })

  test('TC-199-PUB-003 GET /api/testimonials returns [] with none seeded', async () => {
    const res = await request(app).get('/api/testimonials?funnel=paid')
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
    expect(res.body).toHaveLength(0)
  })

  test('TC-199-PUB-004 GET /api/testimonials returns only the requested funnel, in sort order', async () => {
    await query(
      `INSERT INTO testimonials (funnel, name, body, sort_order) VALUES
         ('paid','Bravo','b',2),('paid','Alpha','a',1),('free','Charlie','c',1)`,
    )
    const res = await request(app).get('/api/testimonials?funnel=paid')
    expect(res.status).toBe(200)
    expect(res.body.map((t) => t.name)).toEqual(['Alpha', 'Bravo']) // free excluded, sorted
  })
})
