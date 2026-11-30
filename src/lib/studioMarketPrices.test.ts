import { describe, expect, it } from 'vitest'
import { parseMarketPrices } from './studioMarketPrices'

describe('studio market prices', () => {
  it('keeps money exact in integer fen and supports a points-only listing', () => {
    expect(parseMarketPrices('12', '0.29')).toEqual({ pricePoints: 12, priceCents: 29 })
    expect(parseMarketPrices('5', '')).toEqual({ pricePoints: 5, priceCents: null })
    expect(parseMarketPrices('', '9.9')).toEqual({ pricePoints: null, priceCents: 990 })
  })

  it('rejects fractions of a point, fractions of a fen and amounts outside the integer range', () => {
    expect(() => parseMarketPrices('1.5', '')).toThrow('积分')
    expect(() => parseMarketPrices('', '1.001')).toThrow('金额')
    expect(() => parseMarketPrices('', '21474836.48')).toThrow('金额')
    expect(() => parseMarketPrices('0', '')).toThrow('积分')
  })
})
