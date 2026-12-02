// Settings → Funnel Forms → "Add funnel" (2026-11-27): upload-only funnels.
import { describe, test, expect, beforeEach } from 'vitest'
import { setCustomFunnels, isCustomFunnel, customUploadFunnel, customFunnelLabel } from '../../src/lib/custom-funnels.js'
import { tierSql } from '../../src/lib/funnel-rules.js'

describe('custom funnels', () => {
  beforeEach(() => setCustomFunnels([{ value: 'diabetes-camp', label: 'Diabetes Camp' }]))

  test('a custom funnel filters by its own value', () => {
    expect(tierSql('diabetes-camp')).toBe("funnel = 'diabetes-camp'")
    expect(tierSql('diabetes-camp', { col: 'l.funnel', lp: 'l.landing_page_url' })).toBe("l.funnel = 'diabetes-camp'")
    expect(tierSql('199,diabetes-camp')).toContain("funnel = 'diabetes-camp'")
  })
  test('an unknown value keeps the old "all paid" meaning; built-ins are unchanged', () => {
    expect(tierSql('no-such-funnel')).toBe("funnel = 'paid'")
    expect(tierSql('mdc-camp')).toBe("funnel = 'mdc-camp'")
    expect(tierSql('all')).toBe('')
  })
  test('upload stores the funnel value with no landing page', () => {
    expect(customUploadFunnel('diabetes-camp')).toEqual({ label: 'Diabetes Camp', funnel: 'diabetes-camp', landing: null, custom: true })
    expect(customUploadFunnel('nope')).toBe(null)
    expect(customFunnelLabel('diabetes-camp')).toBe('Diabetes Camp')
  })
  test('only slug values are accepted — nothing unsafe reaches SQL', () => {
    setCustomFunnels([{ value: "x'; drop table leads; --", label: 'bad' }, { value: 'ok-1', label: 'Ok' }])
    expect(isCustomFunnel("x'; drop table leads; --")).toBe(false)
    expect(isCustomFunnel('ok-1')).toBe(true)
  })
  test('after removal it is no longer a funnel', () => {
    setCustomFunnels([])
    expect(isCustomFunnel('diabetes-camp')).toBe(false)
    expect(tierSql('diabetes-camp')).toBe("funnel = 'paid'")
  })
})
