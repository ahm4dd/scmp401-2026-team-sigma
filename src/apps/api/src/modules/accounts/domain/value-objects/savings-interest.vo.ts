import {
  MONTHS_PER_YEAR,
  SAVINGS_ANNUAL_INTEREST_RATE,
} from '@/modules/accounts/domain/accounts.constants.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

/**
 * Computes monthly Savings interest (SR-2.3, ADR 0006, frozen policy #6):
 *   I = B_min_daily * (r / 12), r = 0.0250 annually.
 *
 * Full 34-digit decimal.js precision is preserved across multiplication and division,
 * then rounded once to 4 decimal places using ROUND_HALF_EVEN.
 */
export function calculateMonthlySavingsInterest(minDailyBalance: Money): Money {
  if (minDailyBalance.isNegative()) {
    throw new RangeError('minDailyBalance must be non-negative.')
  }
  return minDailyBalance
    .times(SAVINGS_ANNUAL_INTEREST_RATE)
    .dividedBy(MONTHS_PER_YEAR)
    .roundToStorage()
}
