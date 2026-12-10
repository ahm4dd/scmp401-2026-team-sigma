import { describe, expect, it } from 'vitest'

import { formatUsdAmount } from './format-money.js'

describe('formatUsdAmount', () => {
  it('formats exact API decimal strings without floating-point arithmetic', () => {
    expect(formatUsdAmount('1250.0000')).toBe('$1,250.00')
    expect(formatUsdAmount('-200.0000')).toBe('-$200.00')
    expect(formatUsdAmount('0.0500')).toBe('$0.05')
    expect(formatUsdAmount('999999999999999.9900')).toBe('$999,999,999,999,999.99')
  })
})
