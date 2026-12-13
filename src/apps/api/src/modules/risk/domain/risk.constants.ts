/**
 * Domain constants for Customer Trust Score, Tiered Overdraft, Savings Floor,
 * and EL/NRP Modeling (SRS SR-2.1 to SR-2.4, DR-1, DR-3, ADR 0006).
 *
 * The DR-3 single-transaction AML threshold ($10,000.00) is not a risk concern: it is flagged by
 * the ledger transaction that moves the money (accounts, #35; ADR 0005 amendment).
 *
 * All monetary amounts and rates are exact decimal strings; never JS number arithmetic.
 */
export const KYC_SCORE_MIN = 0
export const KYC_SCORE_MAX = 40

export const CREDIT_SCORE_MIN = 0
export const CREDIT_SCORE_MAX = 35

export const TENURE_SCORE_MIN = 0
export const TENURE_SCORE_MAX = 25

export const TRUST_SCORE_MIN = 0
export const TRUST_SCORE_MAX = 100

/** Penalty deductions subtracted via F_flags (SR-2.1, Rule 06). */
export const DEFAULT_OR_CHARGEBACK_PENALTY = 15
export const SUSPICIOUS_LOCKOUT_PENALTY = 10

/** Inclusive lower bounds for Trust Score risk tiers (SR-2.1). */
export const LOW_MIN = 75
export const MEDIUM_MIN = 50
export const HIGH_MIN = 30

/** Probability of Default PD(T) decimal strings by Risk Tier (SR-2.4, ADR 0006). */
export const RISK_TIER_PD = {
  LOW: '0.0200',
  MEDIUM: '0.1000',
  HIGH: '0.2500',
  CRITICAL: '0.5000',
} as const

/** Loss Given Default LGD for unsecured overdraft exposure (SR-2.4, ADR 0006). */
export const LOSS_GIVEN_DEFAULT = '0.7500'

/** Tiered Current Account overdraft limits L_max as exact decimal strings (SR-2.1, SR-2.2). */
export const CURRENT_OVERDRAFT_LIMIT_BY_TIER = {
  LOW: '500.0000',
  MEDIUM: '200.0000',
  HIGH: '0.0000',
  CRITICAL: '0.0000',
} as const

/**
 * Savings opening-deposit floor guard (UC-02 4a, SR-2.3).
 * Product terms (interest rates and ongoing balance floors) belong to `accounts` per Rule 01
 * and are not emitted by the `risk` context; this constant only guards opening-deposit checks
 * when an opening deposit is supplied during risk pre-evaluation.
 */
export const SAVINGS_MIN_BALANCE_FLOOR = '100.0000'

/** Consecutive billing cycles with NRP < 0 that trigger automatic overdraft suspension (SR-2.4). */
export const NEGATIVE_NRP_SUSPENSION_CYCLES = 2
