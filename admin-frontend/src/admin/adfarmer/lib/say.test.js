// Unit tests for the "small words" prose helpers used to narrate AdFarmer findings.
import { describe, expect, it } from 'vitest'
import { listOf, count, spell, sentence, when, inline } from './say.js'

describe('say prose helpers', () => {
  // TC-FE-ADMIN-009 — listOf joins 0/1/2/3 items with the Oxford-style "and", and honours a custom join word.
  it('listOf builds a grammatical list', () => {
    expect(listOf([])).toBe('')
    expect(listOf(['Ad A'])).toBe('Ad A')
    expect(listOf(['Ad A', 'Ad B'])).toBe('Ad A and Ad B')
    expect(listOf(['Ad A', 'Ad B', 'Ad C'])).toBe('Ad A, Ad B and Ad C')
    expect(listOf(['Ad A', 'Ad B'], 'or')).toBe('Ad A or Ad B')
  })

  // TC-FE-ADMIN-010 — count agrees in number, defaulting the plural to +"s" and honouring an explicit plural.
  it('count pluralises the noun', () => {
    expect(count(1, 'ad')).toBe('1 ad')
    expect(count(3, 'ad')).toBe('3 ads')
    expect(count(2, 'child', 'children')).toBe('2 children')
  })

  // TC-FE-ADMIN-011 — spell writes small whole numbers as words and leaves anything else as digits.
  it('spell words out 0..20 only', () => {
    expect(spell(0)).toBe('no')
    expect(spell(3)).toBe('three')
    expect(spell(20)).toBe('twenty')
    expect(spell(21)).toBe('21')
    expect(spell(2.5)).toBe('2.5')
  })

  // TC-FE-ADMIN-012 — sentence capitalises the first letter; when adds "over" only for period phrases; inline keeps acronyms/coined names.
  it('sentence, when and inline shape prose casing', () => {
    expect(sentence('hello there')).toBe('Hello there')
    expect(sentence('')).toBe('')
    expect(when('the last 7 days')).toBe('over the last 7 days')
    expect(when('this month')).toBe('this month')
    expect(inline('Your CPM this month')).toBe('your CPM this month')
    expect(inline('Purchase199 events')).toBe('Purchase199 events')
  })
})
