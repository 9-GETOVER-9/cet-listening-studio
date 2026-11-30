import { describe, expect, it } from 'vitest'
import { jiufenLoginReturn } from './jiufenLogin'

describe('login return destinations', () => {
  it('preserves the selected lesson, conversation and material', () => {
    for (const path of ['/jiufen?lesson=1', '/community?lesson=%2Fcard%2Ftest', '/community/31268bb6-eba0-45e3-8a6a-e68e632eff82', '/market?product=example', '/messages?to=example']) {
      expect(jiufenLoginReturn(path)).toBe(path)
    }
  })

  it('rejects off-site destinations and unknown routes', () => {
    for (const path of ['//example.org/', '/community\\example.org', '/community/%2f%2fexample.org', '/community\n', '/market/extra', '/admin', null]) {
      expect(jiufenLoginReturn(path)).toBe('/')
    }
  })
})
