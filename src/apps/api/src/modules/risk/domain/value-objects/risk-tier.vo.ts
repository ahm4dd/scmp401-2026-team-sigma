import {
  CURRENT_OVERDRAFT_LIMIT_BY_TIER,
  HIGH_MIN,
  LOW_MIN,
  MEDIUM_MIN,
  RISK_TIER_PD,
  TRUST_SCORE_MAX,
  TRUST_SCORE_MIN,
} from '@/modules/risk/domain/risk.constants.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const RiskTier = {
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL',
} as const

export type RiskTierValue = (typeof RiskTier)[keyof typeof RiskTier]

export function deriveRiskTier(score: number): RiskTierValue {
  if (!Number.isInteger(score) || score < TRUST_SCORE_MIN || score > TRUST_SCORE_MAX) {
    throw new RangeError(
      `Trust score must be an integer between ${TRUST_SCORE_MIN} and ${TRUST_SCORE_MAX}.`,
    )
  }

  if (score >= LOW_MIN) {
    return RiskTier.LOW
  }
  if (score >= MEDIUM_MIN) {
    return RiskTier.MEDIUM
  }
  if (score >= HIGH_MIN) {
    return RiskTier.HIGH
  }
  return RiskTier.CRITICAL
}

export function probabilityOfDefaultForTier(tier: RiskTierValue): string {
  return RISK_TIER_PD[tier]
}

export function currentOverdraftLimitForTier(tier: RiskTierValue): Money {
  return Money.fromDb(CURRENT_OVERDRAFT_LIMIT_BY_TIER[tier])
}
