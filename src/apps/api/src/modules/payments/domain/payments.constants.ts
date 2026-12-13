export const PAYMENT_CURRENCY = 'USD' as const

export const PaymentStatus = {
  PENDING_SETTLEMENT: 'PENDING_SETTLEMENT',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  REVERSED: 'REVERSED',
} as const

export type PaymentStatusValue = (typeof PaymentStatus)[keyof typeof PaymentStatus]

/** DR-3 single-transaction AML reporting threshold (`$10,000.0000`). */
export const PAYMENT_AML_THRESHOLD = '10000.0000'

/** SR-1.4 24h MFA-recovery combined outbound cap (`$200.0000/day`). */
export const PAYMENT_RECOVERY_COOLDOWN_DAILY_LIMIT = '200.0000'

/** SRS §6 circuit-breaker consecutive infrastructure failure threshold. */
export const DEFAULT_PAYMENT_CIRCUIT_FAILURE_THRESHOLD = 5

/** Cooldown interval before an OPEN payment circuit admits a single HALF_OPEN probe. */
export const DEFAULT_PAYMENT_CIRCUIT_RESET_TIMEOUT_MS = 30_000
