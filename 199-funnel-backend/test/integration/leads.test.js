// senior-qa-pro · funnel-backend · lead registration (Form 1) against real DB
import { describe, test, expect, beforeEach, afterAll } from 'vitest'
import request from 'supertest'
import { app } from '../../src/index.js'
import { resetDb, query, closeDb } from '../helpers/db.js'

beforeEach(resetDb)
afterAll(closeDb)

describe('POST /api/leads — registration gate', () => {
  test('TC-199-LEAD-001 rejects a body with no name/phone', async () => {
    const res = await request(app).post('/api/leads').send({ name: '', phone: '' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/name and phone/i)
  })

  test('TC-199-LEAD-002 a valid registration persists exactly one lead row', async () => {
    const res = await request(app)
      .post('/api/leads')
      .send({ name: 'Asha', phone: '9000012345', funnel: 'paid', landing_page_url: 'https://offer.example.com/' })
    expect(res.status).toBe(200)
    const { rows } = await query('SELECT phone, name, funnel FROM leads')
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('Asha')
    expect(rows[0].funnel).toBe('paid')
  })

  test('TC-199-LEAD-003 re-registering the same phone upserts (stays one row)', async () => {
    const body = { name: 'Asha', phone: '9000012345', funnel: 'paid' }
    await request(app).post('/api/leads').send(body)
    await request(app).post('/api/leads').send({ ...body, name: 'Asha Kumar' })
    const { rows } = await query('SELECT phone, name FROM leads')
    expect(rows).toHaveLength(1) // phone is the PK — upsert, not duplicate
  })

  test('TC-199-LEAD-004 first-touch landing_page_url is not overwritten by a later blank', async () => {
    await request(app).post('/api/leads').send({ name: 'Asha', phone: '9000012345', landing_page_url: 'https://first.example.com/' })
    await request(app).post('/api/leads').send({ name: 'Asha', phone: '9000012345' }) // no landing page
    const { rows } = await query('SELECT landing_page_url FROM leads WHERE phone = $1', ['9000012345'])
    expect(rows[0].landing_page_url).toBe('https://first.example.com/')
  })
})
