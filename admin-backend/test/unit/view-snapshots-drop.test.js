// A sale approval drops the preset-view snapshots (2026-11-30: the Sales Board read 243 from a
// snapshot built three minutes before four sales were approved; Fixed Appointments, live, read 247).
// The DB is faked: only the `settings` table is kept (in memory); every other query returns nothing.
import { describe, test, expect, vi, beforeEach } from 'vitest'

const settings = new Map()
let onQuery = null
vi.mock('../../src/db.js', () => ({
  pool: {},
  query: vi.fn(async (sql, params = []) => {
    if (onQuery) await onQuery(sql)
    if (/SELECT value FROM settings/.test(sql)) return { rows: settings.has(params[0]) ? [{ value: settings.get(params[0]) }] : [] }
    if (/INSERT INTO settings/.test(sql)) { settings.set(params[0], params[1]); return { rows: [], rowCount: 1 } }
    return { rows: [], rowCount: 0 }
  }),
}))

const { loadViewSnapshotsFromDb, dropViewSnapshots, checkViewSnapshotsDropped, computeViewSnapshots } = await import('../../src/routes/admin.js')
const blob = (at) => JSON.stringify({ at, entries: { 'sd|all|2026-11-01|2026-11-30': { converted: 243 } } })

beforeEach(() => { settings.clear(); onQuery = null })

describe('view snapshots follow sale approvals', () => {
  test('TC-SNAP-001 a snapshot with no approval after it loads as before', async () => {
    settings.set('view_snapshots', blob('2026-11-30T03:51:11.460Z'))
    expect((await loadViewSnapshotsFromDb()).loaded).toBe(1)
  })

  test('TC-SNAP-002 dropping records the time; a snapshot built before it is not loaded again', async () => {
    settings.set('view_snapshots', blob('2026-11-30T03:51:11.460Z'))
    await dropViewSnapshots()
    expect(settings.get('view_snapshots_dropped_at')).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(await loadViewSnapshotsFromDb()).toEqual({ loaded: 0, stale: true })
  })

  test('TC-SNAP-003 a snapshot built AFTER the drop loads normally', async () => {
    settings.set('view_snapshots_dropped_at', '2026-11-30T03:54:16.000Z')
    settings.set('view_snapshots', blob('2026-11-30T04:01:00.000Z'))
    expect((await loadViewSnapshotsFromDb()).loaded).toBe(1)
  })

  test('TC-SNAP-004 a dev Mac notices a newer drop within its minute check', async () => {
    settings.set('view_snapshots', blob('2026-11-30T03:51:11.460Z'))
    expect((await loadViewSnapshotsFromDb()).loaded).toBe(1)
    settings.set('view_snapshots_dropped_at', '2099-01-01T00:00:00.000Z')
    await checkViewSnapshotsDropped()
    // the old copy is gone and stays gone on the next 10-minute read
    expect(await loadViewSnapshotsFromDb()).toEqual({ loaded: 0, stale: true })
  })

  test('TC-SNAP-005 a build running while a sale is approved does not store its older numbers', async () => {
    let dropped = false
    onQuery = async () => { if (!dropped) { dropped = true; await dropViewSnapshots() } }
    const r = await computeViewSnapshots()
    expect(r.skipped).toBeTruthy()
    expect(settings.has('view_snapshots')).toBe(false)
  })

  test('TC-SNAP-006 with no approval during it, a build stores its snapshot', async () => {
    const r = await computeViewSnapshots()
    expect(r.skipped).toBeUndefined()
    expect(settings.has('view_snapshots')).toBe(true)
  })
})
