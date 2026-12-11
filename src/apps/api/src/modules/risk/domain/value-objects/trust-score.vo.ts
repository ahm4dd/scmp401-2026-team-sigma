import {
  CREDIT_SCORE_MAX,
  CREDIT_SCORE_MIN,
  DEFAULT_OR_CHARGEBACK_PENALTY,
  KYC_SCORE_MAX,
  KYC_SCORE_MIN,
  SUSPICIOUS_LOCKOUT_PENALTY,
  TENURE_SCORE_MAX,
  TENURE_SCORE_MIN,
  TRUST_SCORE_MAX,
  TRUST_SCORE_MIN,
} from '@/modules/risk/domain/risk.constants.js'
import {
  currentOverdraftLimitForTier,
  deriveRiskTier,
  probabilityOfDefaultForTier,
} from '@/modules/risk/domain/value-objects/risk-tier.vo.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface TrustScoreComponentsInput {
  readonly kycScore: number
  readonly creditScore: number
  readonly tenureScore: number
  readonly penaltyFlags?: number
  readonly defaultOrChargebackCount?: number
  readonly suspiciousLockoutCount?: number
}

function assertBoundedInteger(value: number, min: number, max: number, label: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer between ${min} and ${max}.`)
  }
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer.`)
  }
}

/**
 * Immutable Customer Trust Score value object (SRS SR-2.1).
 * T = clamp(K_KYC[0..40] + H_credit[0..35] + B_tenure[0..25] - F_flags, 0, 100)
 */
export class TrustScore {
  readonly #kycScore: number
  readonly #creditScore: number
  readonly #tenureScore: number
  readonly #penaltyFlags: number
  readonly #score: number
  readonly #tier: RiskTierValue

  private constructor(
    kycScore: number,
    creditScore: number,
    tenureScore: number,
    penaltyFlags: number,
    score: number,
    tier: RiskTierValue,
  ) {
    this.#kycScore = kycScore
    this.#creditScore = creditScore
    this.#tenureScore = tenureScore
    this.#penaltyFlags = penaltyFlags
    this.#score = score
    this.#tier = tier
  }

  static calculate(input: TrustScoreComponentsInput): TrustScore {
    assertBoundedInteger(input.kycScore, KYC_SCORE_MIN, KYC_SCORE_MAX, 'kycScore')
    assertBoundedInteger(input.creditScore, CREDIT_SCORE_MIN, CREDIT_SCORE_MAX, 'creditScore')
    assertBoundedInteger(input.tenureScore, TENURE_SCORE_MIN, TENURE_SCORE_MAX, 'tenureScore')

    const hasEventCounts =
      input.defaultOrChargebackCount !== undefined || input.suspiciousLockoutCount !== undefined

    if (input.penaltyFlags !== undefined && hasEventCounts) {
      throw new RangeError('Provide either penaltyFlags or penalty event counts, not both.')
    }

    let resolvedPenaltyFlags: number
    if (input.penaltyFlags !== undefined) {
      assertNonNegativeInteger(input.penaltyFlags, 'penaltyFlags')
      resolvedPenaltyFlags = input.penaltyFlags
    } else {
      const defaults = input.defaultOrChargebackCount ?? 0
      const lockouts = input.suspiciousLockoutCount ?? 0
      assertNonNegativeInteger(defaults, 'defaultOrChargebackCount')
      assertNonNegativeInteger(lockouts, 'suspiciousLockoutCount')
      resolvedPenaltyFlags =
        defaults * DEFAULT_OR_CHARGEBACK_PENALTY + lockouts * SUSPICIOUS_LOCKOUT_PENALTY
    }

    const rawScore = input.kycScore + input.creditScore + input.tenureScore - resolvedPenaltyFlags
    const clampedScore = Math.max(TRUST_SCORE_MIN, Math.min(TRUST_SCORE_MAX, rawScore))
    const tier = deriveRiskTier(clampedScore)

    return new TrustScore(
      input.kycScore,
      input.creditScore,
      input.tenureScore,
      resolvedPenaltyFlags,
      clampedScore,
      tier,
    )
  }

  get kycScore(): number {
    return this.#kycScore
  }

  get creditScore(): number {
    return this.#creditScore
  }

  get tenureScore(): number {
    return this.#tenureScore
  }

  get penaltyFlags(): number {
    return this.#penaltyFlags
  }

  get score(): number {
    return this.#score
  }

  get tier(): RiskTierValue {
    return this.#tier
  }

  get probabilityOfDefault(): string {
    return probabilityOfDefaultForTier(this.#tier)
  }

  get currentOverdraftLimit(): Money {
    return currentOverdraftLimitForTier(this.#tier)
  }
}
