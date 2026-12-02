// senior-qa-pro · Chunk A · admin-backend
// Smoke: the core CRM modules import without throwing and expose their public API.
// DB and Google are mocked — no DB, no network, no production access.
import { describe, test, expect, vi } from 'vitest'

vi.mock('../../src/db.js', () => ({ query: vi.fn(async () => ({ rows: [], rowCount: 0 })), pool: { connect: vi.fn() } }))
vi.mock('../../src/lib/google-sheets.js', () => ({
  accessToken: vi.fn(), sheets: vi.fn(), isConfigured: vi.fn(() => false), spreadsheetIdFromUrl: vi.fn(),
}))
vi.mock('../../src/lib/settings.js', () => ({ getSettings: vi.fn(async () => ({})), setSetting: vi.fn() }))

describe('core module smoke', () => {
  test('TC-SMK-001 converted-sync loads and exports its API', async () => {
    const m = await import('../../src/lib/converted-sync.js')
    expect(typeof m.buildConvertedSheet).toBe('function')
    expect(typeof m.syncConvertedLeads).toBe('function')
    expect(typeof m.convertedSyncEnabled).toBe('function')
  })

  test('TC-SMK-002 pennovate-import loads and exports its API', async () => {
    const m = await import('../../src/lib/pennovate-import.js')
    expect(typeof m.ensurePennovateOrders).toBe('function')
    expect(typeof m.pennovateImportEnabled).toBe('function')
  })

  test('TC-SMK-003 mcp-oauth loads and exposes router + token verifier', async () => {
    const m = await import('../../src/routes/mcp-oauth.js')
    expect(m.oauthRouter).toBeTruthy()
    expect(typeof m.verifyOAuthToken).toBe('function')
    expect(typeof m.ensureOAuthTables).toBe('function')
    expect(typeof m.mountOAuthWellKnown).toBe('function')
  })
})
