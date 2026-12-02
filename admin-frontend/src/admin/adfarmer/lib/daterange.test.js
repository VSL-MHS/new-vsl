// Unit tests for the pure calendar-date helpers used across the AdFarmer date ranges.
// These work on "YYYY-MM-DD" strings and deliberately avoid UTC round-trips.
import { describe, expect, it } from 'vitest'
import {
  isoOf,
  dateOf,
  addDays,
  addMonths,
  startOfMonth,
  endOfMonth,
  startOfWeek,
  clamp,
  daysBetween,
  countDays,
  describeRange,
  formatDay,
  nextSelection,
} from './daterange.js'

describe('daterange date math', () => {
  // TC-FE-ADMIN-001 — isoOf/dateOf round-trip a calendar date without drifting across days.
  it('round-trips an ISO date through dateOf/isoOf', () => {
    expect(isoOf(dateOf('2026-01-05'))).toBe('2026-01-05')
    const d = dateOf('2026-01-05')
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(0)
    expect(d.getDate()).toBe(5)
  })

  // TC-FE-ADMIN-002 — addDays rolls across a month boundary correctly.
  it('addDays crosses month boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  // TC-FE-ADMIN-003 — addMonths clamps the day and startOfMonth/endOfMonth frame a non-leap February.
  it('addMonths and month bounds handle short months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-01')
    expect(startOfMonth('2026-03-15')).toBe('2026-03-01')
    expect(endOfMonth('2026-02-10')).toBe('2026-02-28')
  })
})

describe('daterange ranges', () => {
  // TC-FE-ADMIN-004 — startOfWeek lands on a Sunday at or before the given day.
  it('startOfWeek returns the Sunday of the week', () => {
    const sow = startOfWeek('2026-11-04') // a Wednesday
    expect(dateOf(sow).getDay()).toBe(0)
    expect(sow <= '2026-11-04').toBe(true)
  })

  // TC-FE-ADMIN-005 — clamp keeps an in-range date and pulls out-of-range dates to the nearest bound.
  it('clamp holds within bounds and snaps outside them', () => {
    expect(clamp('2026-01-05', '2026-01-01', '2026-01-10')).toBe('2026-01-05')
    expect(clamp('2025-12-20', '2026-01-01', '2026-01-10')).toBe('2026-01-01')
    expect(clamp('2026-02-20', '2026-01-01', '2026-01-10')).toBe('2026-01-10')
  })

  // TC-FE-ADMIN-006 — daysBetween is exclusive, countDays is inclusive.
  it('daysBetween and countDays agree by one (inclusive vs exclusive)', () => {
    expect(daysBetween('2026-01-01', '2026-01-08')).toBe(7)
    expect(countDays('2026-01-01', '2026-01-08')).toBe(8)
    expect(countDays('2026-01-01', null)).toBeNull()
  })

  // TC-FE-ADMIN-007 — describeRange narrates the three shapes (all-time, single day, span).
  it('describeRange narrates empty, single-day and span ranges', () => {
    expect(describeRange(null, null)).toBe('All time')
    expect(describeRange('2026-01-05', '2026-01-05')).toBe(formatDay('2026-01-05'))
    const span = describeRange('2026-01-01', '2026-01-08')
    expect(span).toContain(formatDay('2026-01-01'))
    expect(span).toContain(formatDay('2026-01-08'))
    expect(span).toContain('–')
  })

  // TC-FE-ADMIN-008 — nextSelection opens a fresh selection, then closes it, swapping ends when picked backwards.
  it('nextSelection drives the two-click range picker', () => {
    const first = nextSelection({ from: null, to: null, picking: false }, '2026-01-10')
    expect(first).toEqual({ from: '2026-01-10', to: null, picking: true })

    const forward = nextSelection(first, '2026-01-20')
    expect(forward).toEqual({ from: '2026-01-10', to: '2026-01-20', picking: false })

    const backward = nextSelection(first, '2026-01-01')
    expect(backward).toEqual({ from: '2026-01-01', to: '2026-01-10', picking: false })
  })
})
