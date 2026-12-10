import { Decimal } from 'decimal.js'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'

/**
 * Private decimal.js clone (ADR 0006, DR-1): 34-digit IEEE 754 decimal128 precision
 * and banker's rounding (ROUND_HALF_EVEN). Never call global Decimal.set().
 */
const D = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN })

const AMOUNT_INPUT = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/u
const DB_DECIMAL_PATTERN = /^-?(0|[1-9]\d{0,14})(\.\d{1,4})?$/u

export class Money {
  readonly #value: Decimal

  private constructor(value: Decimal) {
    this.#value = value
  }

  static zero(): Money {
    return new Money(new D('0'))
  }

  /**
   * Constructs Money from a trusted PostgreSQL numeric(19,4) string.
   */
  static fromDb(value: string): Money {
    if (!DB_DECIMAL_PATTERN.test(value)) {
      throw new TypeError(`Invalid database money string: ${value}`)
    }
    return new Money(new D(value))
  }

  /**
   * Parses an untrusted positive client amount string (ADR 0006).
   * Callers pass ERR_INVALID_AMOUNT or ERR_INVALID_DEPOSIT_AMOUNT per SRS.
   */
  static parsePositiveAmount(value: string, invalidCode: ErrorCodeValue): Money {
    if (!AMOUNT_INPUT.test(value)) {
      throw new DomainError(invalidCode)
    }
    const parsed = new D(value)
    if (parsed.lte(0)) {
      throw new DomainError(invalidCode)
    }
    return new Money(parsed)
  }

  plus(other: Money): Money {
    return new Money(this.#value.plus(other.#value))
  }

  minus(other: Money): Money {
    return new Money(this.#value.minus(other.#value))
  }

  /**
   * Multiplies by an exact decimal rate string (e.g., '0.025', '0.75').
   * Keeps full 34-digit precision; round once at the documented boundary.
   */
  times(rate: string): Money {
    return new Money(this.#value.times(new D(rate)))
  }

  /**
   * Divides by an exact decimal divisor string (e.g., '12' for monthly interest).
   */
  dividedBy(divisor: string): Money {
    const parsedDivisor = new D(divisor)
    if (parsedDivisor.isZero()) {
      throw new RangeError('Division by zero is not allowed.')
    }
    return new Money(this.#value.dividedBy(parsedDivisor))
  }

  /**
   * Rounds once to 4 decimal places using ROUND_HALF_EVEN (banker's rounding).
   */
  roundToStorage(): Money {
    return new Money(new D(this.#value.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN)))
  }

  lt(other: Money): boolean {
    return this.#value.lt(other.#value)
  }

  lte(other: Money): boolean {
    return this.#value.lte(other.#value)
  }

  gt(other: Money): boolean {
    return this.#value.gt(other.#value)
  }

  gte(other: Money): boolean {
    return this.#value.gte(other.#value)
  }

  equals(other: Money): boolean {
    return this.#value.equals(other.#value)
  }

  isNegative(): boolean {
    return this.#value.isNegative()
  }

  isZero(): boolean {
    return this.#value.isZero()
  }

  toDb(): string {
    return this.#value.toFixed(4, Decimal.ROUND_HALF_EVEN)
  }

  toJSON(): string {
    return this.toDb()
  }

  toString(): string {
    return this.toDb()
  }
}
