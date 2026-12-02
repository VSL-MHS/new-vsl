// Media clean-up (runMediaRetention, lib/s3-media.js) — the user's rules of
// 2026-11-16: attendance selfies kept 45 days, call recordings kept 90 days,
// chat / Query files + selfies in S3 only. DB and S3 are MOCKED — no database,
// no bucket, no production access.
import { describe, test, expect, beforeEach, vi } from 'vitest'

vi.mock('../../src/db.js', () => ({ query: vi.fn(), pool: {} }))
vi.mock('../../src/lib/storage.js', () => ({
  s3Enabled: vi.fn(() => true), s3Put: vi.fn(async (k) => k), s3Delete: vi.fn(async () => {}),
  s3Head: vi.fn(), s3Stream: vi.fn(), s3SignedUrl: vi.fn(), newKey: vi.fn((p, e) => `${p}/new.${e}`),
  extOf: vi.fn(() => 'bin'), deleteMedia: vi.fn(async () => {}),
}))

import { query } from '../../src/db.js'
import { s3Enabled, s3Delete, s3Head, deleteMedia } from '../../src/lib/storage.js'
import { runMediaRetention, CHECKIN_PHOTO_DAYS, RECORDING_DAYS } from '../../src/lib/s3-media.js'

// Answers each SQL the pass sends, from a small fake state; records every call.
function fakeDb({ oldSelfies = [], dbOnly = [], withBytes = [], oldCalls = [] } = {}) {
  const sql = []
  query.mockImplementation(async (text, params) => {
    sql.push({ text, params })
    if (/to_regclass\('public\.staff_checkins'\)/.test(text)) return { rows: [{ ok: true }] }
    if (/FROM media WHERE kind = 'checkin'/.test(text)) { const r = oldSelfies.splice(0); return { rows: r.map((id) => ({ id })) } }
    if (/UPDATE staff_checkins SET photo_id = NULL/.test(text)) return { rowCount: params[0].length }
    if (/s3_key IS NULL AND data IS NOT NULL AND kind = ANY/.test(text)) return { rows: [] }
    if (/s3_key IS NOT NULL AND data IS NOT NULL/.test(text)) return { rows: withBytes }
    if (/UPDATE media SET data = NULL/.test(text)) return { rowCount: 1 }
    if (/FROM calls/.test(text) && /SELECT id, recording_s3_key/.test(text)) { const r = oldCalls.splice(0); return { rows: r } }
    if (/UPDATE calls SET recording_url = NULL/.test(text)) return { rowCount: params[0].length }
    return { rows: [], rowCount: 0 }
  })
  return sql
}

beforeEach(() => {
  query.mockReset(); s3Delete.mockClear(); s3Head.mockReset(); deleteMedia.mockClear()
  s3Enabled.mockReturnValue(true)
  process.env.ENABLE_MEDIA_RETENTION = 'true'   // shipped OFF behind this switch; the tests run the pass itself
})

describe('media retention', () => {
  test('TC-MR-001 windows are 45 days for selfies, 90 days for recordings', () => {
    expect(CHECKIN_PHOTO_DAYS).toBe(45)
    expect(RECORDING_DAYS).toBe(90)
  })

  test('TC-MR-002 old selfies are unlinked from attendance first, then deleted (row + S3)', async () => {
    const sql = fakeDb({ oldSelfies: [11, 12] })
    const out = await runMediaRetention()
    const pick = sql.find((q) => /FROM media WHERE kind = 'checkin'/.test(q.text))
    expect(pick.text).toMatch(/interval '45 days'/)
    const unlinkAt = sql.findIndex((q) => /UPDATE staff_checkins SET photo_id = NULL/.test(q.text))
    expect(unlinkAt).toBeGreaterThan(-1)
    expect(sql[unlinkAt].params[0]).toEqual([11, 12])
    expect(deleteMedia.mock.calls.map((c) => c[0])).toEqual([11, 12])
    expect(out.counts.photos).toBe(2)
  })

  test('TC-MR-003 DB bytes are dropped only when the S3 object has the same size', async () => {
    const sql = fakeDb({ withBytes: [{ id: 1, s3_key: 'media/chat/a', size: 100 }, { id: 2, s3_key: 'media/query/b', size: 50 }, { id: 3, s3_key: 'media/checkin/c', size: 70 }] })
    s3Head.mockImplementation(async (k) => (k === 'media/chat/a' ? { size: 100 } : k === 'media/query/b' ? { size: 49 } : null))
    const out = await runMediaRetention()
    const drops = sql.filter((q) => /UPDATE media SET data = NULL/.test(q.text)).map((q) => q.params[0])
    expect(drops).toEqual([1])                // 2 = size mismatch, 3 = missing in S3 → kept
    const pick = sql.find((q) => /s3_key IS NOT NULL AND data IS NOT NULL/.test(q.text))
    expect(pick.params[0]).toEqual(['chat', 'query', 'checkin'])   // never the VSL video etc.
    expect(out.counts.dropped).toBe(1)
  })

  test('TC-MR-004 recordings over 90 days: S3 copy deleted and the link cleared', async () => {
    const sql = fakeDb({ oldCalls: [{ id: 5, recording_s3_key: 'recordings/2026/07/5.mp3' }, { id: 6, recording_s3_key: null }] })
    const out = await runMediaRetention()
    const pick = sql.find((q) => /FROM calls/.test(q.text) && /SELECT id, recording_s3_key/.test(q.text))
    expect(pick.text).toMatch(/interval '90 days'/)
    expect(s3Delete.mock.calls.map((c) => c[0])).toEqual(['recordings/2026/07/5.mp3'])
    const upd = sql.find((q) => /UPDATE calls SET recording_url = NULL, recording_s3_key = NULL/.test(q.text))
    expect(upd.params[0]).toEqual([5, 6])
    expect(out.counts.recordings).toBe(2)
  })

  test('TC-MR-005 no bucket configured → nothing is touched', async () => {
    s3Enabled.mockReturnValue(false)
    const sql = fakeDb({ oldSelfies: [1], oldCalls: [{ id: 1, recording_s3_key: 'k' }] })
    expect(await runMediaRetention()).toBe('No bucket configured')
    expect(sql).toHaveLength(0)
    expect(deleteMedia).not.toHaveBeenCalled()
  })
})
