import { describe, expect, it } from 'vitest'

import { formatUsdAmount } from './format-money.js'

describe('formatUsdAmount', () => {
  it('formats exact API decimal strings without floating-point arithmetic', () => {
    expect(formatUsdAmount('1250.0000')).toBe('$1,250.00')
    expect(formatUsdAmount('-200.0000')).toBe('-$200.00')
    expect(formatUsdAmount('0.0500')).toBe('$0.05')
    expect(formatUsdAmount('999999999999999.9900')).toBe('$999,999,999,999,999.99')
    expect(formatUsdAmount('0')).toBe('$0.00')
    expect(formatUsdAmount('42')).toBe('$42.00')
    expect(formatUsdAmount('12.5')).toBe('$12.50')
    expect(formatUsdAmount('  1250.0000  ')).toBe('$1,250.00')
    expect(formatUsdAmount('00012.3400')).toBe('$12.34')
  })

  it('rounds to 2 decimal places using half-even (banker) rounding instead of truncating', () => {
    expect(formatUsdAmount('2.0899')).toBe('$2.09')
    expect(formatUsdAmount('2.0850')).toBe('$2.08')
    expect(formatUsdAmount('2.0750')).toBe('$2.08')
    expect(formatUsdAmount('2.0851')).toBe('$2.09')
    expect(formatUsdAmount('2.0850000001')).toBe('$2.09')
    expect(formatUsdAmount('2.0850000000')).toBe('$2.08')
    expect(formatUsdAmount('2.0849')).toBe('$2.08')
    expect(formatUsdAmount('0.9950')).toBe('$1.00')
    expect(formatUsdAmount('999.9999')).toBe('$1,000.00')
  })

  it('never produces negative zero and rounds negative values symmetrically', () => {
    expect(formatUsdAmount('-0.001')).toBe('$0.00')
    expect(formatUsdAmount('-0.0049')).toBe('$0.00')
    expect(formatUsdAmount('-0.0050')).toBe('$0.00')
    expect(formatUsdAmount('-0.0000')).toBe('$0.00')
    expect(formatUsdAmount('-0')).toBe('$0.00')
    expect(formatUsdAmount('-0.0051')).toBe('-$0.01')
    expect(formatUsdAmount('-0.0150')).toBe('-$0.02')
    expect(formatUsdAmount('-0.0250')).toBe('-$0.02')
    expect(formatUsdAmount('-1234.5678')).toBe('-$1,234.57')
    expect(formatUsdAmount('-999.9999')).toBe('-$1,000.00')
  })

  it('preserves exact precision and comma grouping beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatUsdAmount('99999999999999999.9950')).toBe('$100,000,000,000,000,000.00')
    expect(formatUsdAmount('99999999999999999.9850')).toBe('$99,999,999,999,999,999.98')
    expect(formatUsdAmount('-99999999999999999.9950')).toBe('-$100,000,000,000,000,000.00')
  })

  it('returns malformed decimal strings unchanged', () => {
    expect(formatUsdAmount('')).toBe('')
    expect(formatUsdAmount('   ')).toBe('   ')
    expect(formatUsdAmount('not-a-number')).toBe('not-a-number')
    expect(formatUsdAmount('1e5')).toBe('1e5')
    expect(formatUsdAmount('+12.34')).toBe('+12.34')
    expect(formatUsdAmount('12.34.56')).toBe('12.34.56')
    expect(formatUsdAmount('.50')).toBe('.50')
    expect(formatUsdAmount('12.')).toBe('12.')
  })
})
