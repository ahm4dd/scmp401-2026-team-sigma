export const TRANSFER_CURRENCY = 'USD' as const

/** SR-3.4 daily UTC transfer cap per source account. */
export const DAILY_TRANSFER_LIMIT = '5000.0000'

/** SR-3.4 step-up MFA threshold (strictly greater than $2,500.00 requires X-Step-Up-Token). */
export const STEP_UP_MFA_THRESHOLD = '2500.0000'

/** SR-1.4 / frozen policy #10 24-hour MFA-reset cooldown cap across outbound transfers & payments. */
export const RECOVERY_COOLDOWN_DAILY_LIMIT = '200.0000'

/** DR-3 single-transaction AML reporting threshold. */
export const AML_TRANSACTION_THRESHOLD = '10000.0000'
