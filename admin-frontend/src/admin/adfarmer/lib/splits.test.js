// Page Test rotation: people are dealt in rounds, A's turns first, then B's, then C's,
// and every 20 people match the share (the user's rule, 2026-11-12).
import { describe, expect, it } from 'vitest'
import { nextPage } from './splits.js'

const splitOf = (...weights) => ({
  code: 'SP1',
  active: true,
  pages: weights.map((weight, i) => ({ key: 'ABCD'[i], url: `https://x.test/${'ABCD'[i]}`, weight })),
})

// The order the next `n` people are sent in, starting from `served`.
function deal(split, n, served = {}) {
  const counts = { ...served }
  let order = ''
  for (let i = 0; i < n; i++) {
    const page = nextPage(split, counts)
    counts[page.key] = (counts[page.key] || 0) + 1
    order += page.key
  }
  return { order, counts }
}

const tally = (order) => [...order].reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {})

describe('page test rounds', () => {
  it('80/10/10 is A eight times, then B, then C, again', () => {
    expect(deal(splitOf(80, 10, 10), 20).order).toBe('AAAAAAAABC' + 'AAAAAAAABC')
  })

  it("60/20/20 is the user's own example: three A, then B, then C", () => {
    expect(deal(splitOf(60, 20, 20), 10).order).toBe('AAABC' + 'AAABC')
  })

  it('50/50 alternates and 75/25 is three A then B', () => {
    expect(deal(splitOf(50, 50), 6).order).toBe('ABABAB')
    expect(deal(splitOf(75, 25), 8).order).toBe('AAAB' + 'AAAB')
  })

  it('every 20 people match any share in steps of 5', () => {
    for (const w of [[80, 10, 10], [70, 20, 10], [50, 25, 25], [85, 10, 5], [40, 30, 30], [55, 45], [35, 25, 25, 15]]) {
      const { order } = deal(splitOf(...w), 200)
      for (let s = 0; s < 200; s += 20) {
        const got = tally(order.slice(s, s + 20))
        w.forEach((share, i) => expect(got['ABCD'[i]] || 0).toBe(share / 5))
      }
    }
  })

  it('a share with no short round goes in rounds of 20, exact at 100', () => {
    const { order } = deal(splitOf(33, 33, 34), 100)
    expect(order.slice(0, 20)).toBe('A'.repeat(7) + 'B'.repeat(6) + 'C'.repeat(7))
    expect(tally(order)).toEqual({ A: 33, B: 33, C: 34 })
    for (let s = 0; s < 100; s += 20) {
      const got = tally(order.slice(s, s + 20))
      for (const k of 'ABC') expect(Math.abs(got[k] - 20 * (k === 'C' ? 0.34 : 0.33))).toBeLessThan(1)
    }
  })

  it('counts left by the old chooser are put right within the round', () => {
    // The old chooser had sent A, B, C to the first three people.
    const { order, counts } = deal(splitOf(80, 10, 10), 7, { A: 1, B: 1, C: 1 })
    expect(order).toBe('AAAAAAA')
    expect(counts).toEqual({ A: 8, B: 1, C: 1 })
    expect(deal(splitOf(80, 10, 10), 10, counts).order).toBe('AAAAAAAABC')
  })

  it('pages that are off or have no address take no turn; a paused test has none', () => {
    const split = splitOf(80, 10, 10)
    split.pages[1].url = ''
    expect(deal(split, 9).order).toBe('AAAAAAAAC')
    expect(nextPage({ ...split, active: false }, {})).toBe(null)
  })
})
