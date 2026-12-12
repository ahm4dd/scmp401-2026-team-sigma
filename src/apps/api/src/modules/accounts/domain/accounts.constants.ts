export const ACCOUNT_CURRENCY = 'USD' as const

export const AccountStatus = {
  ACTIVE: 'ACTIVE',
  FROZEN: 'FROZEN',
  CLOSED: 'CLOSED',
} as const

export type AccountStatusValue = (typeof AccountStatus)[keyof typeof AccountStatus]

/** Exact decimal string constants for Savings and transaction limits (DR-1, ADR 0006). */
export const SAVINGS_MIN_BALANCE_FLOOR = '100.0000'
export const SAVINGS_ANNUAL_INTEREST_RATE = '0.0250'
export const CURRENT_ANNUAL_INTEREST_RATE = '0.0000'
export const MONTHS_PER_YEAR = '12'

/** SR-3.1 daily UTC withdrawal cap. */
export const DAILY_WITHDRAWAL_LIMIT = '2000.0000'

/** DR-3 single-transaction AML reporting threshold. */
export const AML_TRANSACTION_THRESHOLD = '10000.0000'

/** SR-3.2 self-service single-deposit ceiling. */
export const DEPOSIT_CEILING_AMOUNT = '50000.0000'

/** Internal GL account codes (ADR 0012). */
export const GlAccountCode = {
  CASH_CLEARING: 'CASH_CLEARING',
  MERCHANT_SETTLEMENT: 'MERCHANT_SETTLEMENT',
  FEE_INCOME: 'FEE_INCOME',
  INTEREST_EXPENSE: 'INTEREST_EXPENSE',
} as const

export type GlAccountCodeValue = (typeof GlAccountCode)[keyof typeof GlAccountCode]
