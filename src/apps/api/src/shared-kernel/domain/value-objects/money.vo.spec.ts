import { Decimal } from 'decimal.js'
import { describe, expect, it } from 'vitest'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { Money } from './money.vo.js'

describe('money value object (DR-1, ADR 0006)', () => {
  it('parses valid positive client amounts and formats to 4 decimal places', () => {
    const amount = Money.parsePositiveAmount('125.5', ErrorCode.ERR_INVALID_AMOUNT)
    expect(amount.toDb()).toBe('125.5000')
    expect(amount.toJSON()).toBe('125.5000')
    expect(amount.toString()).toBe('125.5000')
  })

  it('throws the caller-supplied error code for invalid inputs', () => {
    expect(() => Money.parsePositiveAmount('0', ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)).toThrowError(
      DomainError,
    )

    expect(() =>
      Money.parsePositiveAmount('10.123', ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT }))

    for (const invalid of ['', '0.00', '-5.00', '+5.00', '1e4', '01.00', 'abc']) {
      expect(() => Money.parsePositiveAmount(invalid, ErrorCode.ERR_INVALID_AMOUNT)).toThrowError(
        DomainError,
      )
    }
  })

  it('performs exact fixed-point arithmetic without floating-point drift', () => {
    const a = Money.parsePositiveAmount('0.1', ErrorCode.ERR_INVALID_AMOUNT)
    const b = Money.parsePositiveAmount('0.2', ErrorCode.ERR_INVALID_AMOUNT)
    expect(a.plus(b).toDb()).toBe('0.3000')

    const balance = Money.fromDb('200.0000')
    const withdrawal = Money.parsePositiveAmount('400.00', ErrorCode.ERR_INVALID_AMOUNT)
    const after = balance.minus(withdrawal)
    expect(after.isNegative()).toBe(true)
    expect(after.toDb()).toBe('-200.0000')
  })

  it('applies banker rounding (ROUND_HALF_EVEN) at the storage boundary', () => {
    // 1.00005 -> rounds to even (1.0000); 1.00015 -> rounds to even (1.0002)
    const evenDown = Money.fromDb('1.0000').plus(Money.fromDb('0.0001').times('0.5'))
    const evenUp = Money.fromDb('1.0001').plus(Money.fromDb('0.0001').times('0.5'))
    expect(evenDown.toDb()).toBe('1.0000')
    expect(evenUp.toDb()).toBe('1.0002')
    expect(evenUp.roundToStorage().toDb()).toBe('1.0002')
  })

  it('computes monthly savings interest and risk formulas at full precision', () => {
    // SR-2.3: I = B_min_daily * 0.025 / 12
    const minBalance = Money.fromDb('1000.0000')
    const monthlyInterest = minBalance.times('0.025').dividedBy('12')
    expect(monthlyInterest.toDb()).toBe('2.0833')

    // SR-2.4: EL = PD * EAD * LGD
    const ead = Money.fromDb('500.0000')
    const expectedLoss = ead.times('0.10').times('0.75')
    expect(expectedLoss.toDb()).toBe('37.5000')
  })

  it('does not mutate the global Decimal precision or rounding config', () => {
    const beforePrecision = Decimal.precision
    const beforeRounding = Decimal.rounding
    Money.fromDb('10.0000').times('0.025')
    expect(Decimal.precision).toBe(beforePrecision)
    expect(Decimal.rounding).toBe(beforeRounding)
  })

  it('supports comparisons, zero checks, and guards against invalid DB strings or divide-by-zero', () => {
    const zero = Money.zero()
    const hundred = Money.fromDb('100.0000')
    expect(zero.isZero()).toBe(true)
    expect(zero.lt(hundred)).toBe(true)
    expect(zero.lte(zero)).toBe(true)
    expect(hundred.gt(zero)).toBe(true)
    expect(hundred.gte(hundred)).toBe(true)
    expect(hundred.equals(Money.fromDb('100.0000'))).toBe(true)

    expect(() => Money.fromDb('not-a-number')).toThrowError(TypeError)
    expect(() => hundred.dividedBy('0')).toThrowError(RangeError)
  })
})
