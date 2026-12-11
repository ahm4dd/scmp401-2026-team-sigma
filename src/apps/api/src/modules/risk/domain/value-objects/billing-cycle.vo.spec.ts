import { describe, expect, it } from 'vitest'

import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

describe('billing cycle value object (SR-2.4, frozen policy #7: UTC calendar month)', () => {
  it('parses a YYYY-MM UTC calendar month and round-trips its value', () => {
    const cycle = BillingCycle.parse('2026-11')

    expect(cycle.value).toBe('2026-11')
    expect(cycle.toString()).toBe('2026-11')
  })

  it.each(['2026-13', '2026-00', '2026-1', '26-11', '2026/11', '2026-11-01', '', ' 2026-11'])(
    'rejects malformed cycle %j with ERR_VALIDATION_FAILED',
    (raw) => {
      expect(() => BillingCycle.parse(raw)).toThrowError(DomainError)
      expect(() => BillingCycle.parse(raw)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_VALIDATION_FAILED }),
      )
    },
  )

  it('orders cycles chronologically across year boundaries', () => {
    const november = BillingCycle.parse('2026-11')
    const december = BillingCycle.parse('2026-12')
    const january = BillingCycle.parse('2027-01')

    expect(december.isAfter(november)).toBe(true)
    expect(january.isAfter(december)).toBe(true)
    expect(november.isAfter(december)).toBe(false)
    expect(november.isAfter(BillingCycle.parse('2026-11'))).toBe(false)
    expect(november.equals(BillingCycle.parse('2026-11'))).toBe(true)
    expect(november.equals(december)).toBe(false)
  })

  it('detects exactly-adjacent months, including December to January', () => {
    const september = BillingCycle.parse('2026-09')
    const october = BillingCycle.parse('2026-10')
    const november = BillingCycle.parse('2026-11')

    expect(october.isImmediatelyAfter(september)).toBe(true)
    expect(november.isImmediatelyAfter(september)).toBe(false)
    expect(september.isImmediatelyAfter(october)).toBe(false)
    expect(october.isImmediatelyAfter(october)).toBe(false)
    expect(BillingCycle.parse('2027-01').isImmediatelyAfter(BillingCycle.parse('2026-12'))).toBe(
      true,
    )
    expect(BillingCycle.parse('2027-12').isImmediatelyAfter(BillingCycle.parse('2026-12'))).toBe(
      false,
    )
  })
})
