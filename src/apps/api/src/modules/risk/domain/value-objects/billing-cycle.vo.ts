import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

const BILLING_CYCLE_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/u
const MONTHS_PER_YEAR = 12

/**
 * Immutable UTC calendar-month billing cycle, `YYYY-MM` (SR-2.4, frozen policy #7).
 *
 * A cycle is always supplied by the caller that closes the month; it is never derived from the
 * wall clock, so a job that runs at 00:05Z on the 1st still labels the month it is closing.
 */
export class BillingCycle {
  readonly #value: string
  /** Months since year 0: makes ordering and adjacency plain integer comparisons. */
  readonly #monthIndex: number

  private constructor(value: string, monthIndex: number) {
    this.#value = value
    this.#monthIndex = monthIndex
  }

  static parse(value: string): BillingCycle {
    const match = BILLING_CYCLE_PATTERN.exec(value)
    if (match === null) {
      throw new DomainError(
        ErrorCode.ERR_VALIDATION_FAILED,
        'Billing cycle must be a UTC calendar month in YYYY-MM format.',
      )
    }
    // Both groups are guaranteed by the pattern; these are calendar integers, not money.
    return new BillingCycle(value, Number(match[1]) * MONTHS_PER_YEAR + Number(match[2]) - 1)
  }

  get value(): string {
    return this.#value
  }

  equals(other: BillingCycle): boolean {
    return this.#monthIndex === other.#monthIndex
  }

  isAfter(other: BillingCycle): boolean {
    return this.#monthIndex > other.#monthIndex
  }

  /** True only when this cycle is the calendar month directly following `previous`. */
  isImmediatelyAfter(previous: BillingCycle): boolean {
    return this.#monthIndex === previous.#monthIndex + 1
  }

  toString(): string {
    return this.#value
  }
}
