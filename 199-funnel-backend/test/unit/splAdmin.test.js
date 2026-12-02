// SPL Webinar /admin — password check + login token (pure functions, no DB).
import { describe, it, expect, beforeAll } from 'vitest'
import crypto from 'node:crypto'

let mod
const salt = crypto.randomBytes(16)
const HASH = `scrypt$${salt.toString('hex')}$${crypto.scryptSync('spl@2026', salt, 32).toString('hex')}`

beforeAll(async () => {
  process.env.ADMIN_TOKEN ||= 'test-admin-token'
  process.env.SPL_ADMIN_PASSWORD_HASH = HASH
  mod = await import('../../src/routes/splAdmin.js')
})

describe('checkPassword', () => {
  it('accepts the right password', () => {
    expect(mod.checkPassword('spl@2026', HASH)).toBe(true)
  })
  it('rejects a wrong, empty or missing password', () => {
    expect(mod.checkPassword('spl@2025', HASH)).toBe(false)
    expect(mod.checkPassword('', HASH)).toBe(false)
    expect(mod.checkPassword(undefined, HASH)).toBe(false)
  })
  it('rejects everything when no hash is configured', () => {
    expect(mod.checkPassword('spl@2026', '')).toBe(false)
    expect(mod.checkPassword('spl@2026', 'plain-text')).toBe(false)
  })
})

describe('login token', () => {
  it('verifies a fresh token', () => {
    expect(mod.verifyToken(mod.makeToken())).toBe(true)
  })
  it('expires after 12 hours', () => {
    const t = mod.makeToken(Date.now())
    expect(mod.verifyToken(t, Date.now() + 12 * 60 * 60 * 1000 + 1)).toBe(false)
  })
  it('rejects a tampered or junk token', () => {
    const [body, sig] = mod.makeToken().split('.')
    const longer = Buffer.from(JSON.stringify({ exp: Date.now() + 9e12 })).toString('base64url')
    expect(mod.verifyToken(`${longer}.${sig}`)).toBe(false)
    expect(mod.verifyToken(`${body}.x${sig.slice(1)}`)).toBe(false)
    expect(mod.verifyToken('')).toBe(false)
    expect(mod.verifyToken('abc')).toBe(false)
  })
  it('stops working when the password changes', () => {
    const t = mod.makeToken()
    const s2 = crypto.randomBytes(16)
    process.env.SPL_ADMIN_PASSWORD_HASH = `scrypt$${s2.toString('hex')}$${crypto.scryptSync('new-pass', s2, 32).toString('hex')}`
    expect(mod.verifyToken(t)).toBe(false)
    process.env.SPL_ADMIN_PASSWORD_HASH = HASH
  })
})
