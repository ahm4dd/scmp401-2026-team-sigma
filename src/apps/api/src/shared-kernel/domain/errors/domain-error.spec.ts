import { describe, expect, it } from 'vitest'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ERROR_CATALOG, ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

describe('domain error (ADR 0002)', () => {
  it('defaults detail and message to the catalog entry when no override is supplied', () => {
    const error = new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('DomainError')
    expect(error.code).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)
    expect(error.detail).toBe(ERROR_CATALOG[ErrorCode.ERR_INSUFFICIENT_FUNDS].defaultDetail)
    expect(error.message).toBe(error.detail)
  })

  it('uses the caller-supplied safe detail when provided', () => {
    const error = new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR, 'Savings floor is $100.00.')

    expect(error.code).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    expect(error.detail).toBe('Savings floor is $100.00.')
    expect(error.message).toBe('Savings floor is $100.00.')
  })

  it('stores positive integer retryAfterSeconds when provided and ignores invalid values', () => {
    const locked = new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
      retryAfterSeconds: 900,
    })
    const invalidZero = new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
      retryAfterSeconds: 0,
    })
    const invalidFloat = new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
      retryAfterSeconds: 1.5,
    })

    expect(locked.retryAfterSeconds).toBe(900)
    expect(invalidZero.retryAfterSeconds).toBeUndefined()
    expect(invalidFloat.retryAfterSeconds).toBeUndefined()
  })
})
