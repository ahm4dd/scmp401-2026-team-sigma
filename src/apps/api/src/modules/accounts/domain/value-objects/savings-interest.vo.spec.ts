import { describe, expect, it } from 'vitest'

import { calculateMonthlySavingsInterest } from '@/modules/accounts/domain/value-objects/savings-interest.vo.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

describe('calculateMonthlySavingsInterest (SR-2.3, ADR 0006)', () => {
  it('computes I = B_min_daily * 0.025 / 12 rounded to 4 decimal places', () => {
    expect(calculateMonthlySavingsInterest(Money.fromDb('1000.0000')).toDb()).toBe('2.0833')
    expect(calculateMonthlySavingsInterest(Money.fromDb('1200.0000')).toDb()).toBe('2.5000')
    expect(calculateMonthlySavingsInterest(Money.fromDb('500.0000')).toDb()).toBe('1.0417')
  })

  it('applies ROUND_HALF_EVEN (banker rounding) at the 4th decimal place', () => {
    // 0.024 * 0.025 / 12 = 0.00005 -> rounds half-to-even toward 0.0000
    expect(calculateMonthlySavingsInterest(Money.fromDb('0.0240')).toDb()).toBe('0.0000')
    // 0.072 * 0.025 / 12 = 0.00015 -> rounds half-to-even toward 0.0002
    expect(calculateMonthlySavingsInterest(Money.fromDb('0.0720')).toDb()).toBe('0.0002')
    // 0.120 * 0.025 / 12 = 0.00025 -> rounds half-to-even toward 0.0002
    expect(calculateMonthlySavingsInterest(Money.fromDb('0.1200')).toDb()).toBe('0.0002')
    // 0.168 * 0.025 / 12 = 0.00035 -> rounds half-to-even toward 0.0004
    expect(calculateMonthlySavingsInterest(Money.fromDb('0.1680')).toDb()).toBe('0.0004')
  })

  it('returns 0.0000 for zero balance and throws for negative balance', () => {
    expect(calculateMonthlySavingsInterest(Money.zero()).toDb()).toBe('0.0000')
    expect(() => calculateMonthlySavingsInterest(Money.fromDb('-1.0000'))).toThrow(RangeError)
  })
})
