import type { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const RISK_PROFILE_REPOSITORY_TOKEN = Symbol('RISK_PROFILE_REPOSITORY_TOKEN')

export interface RiskEvaluationRecord {
  readonly riskProfileId: string
  readonly userId: string
  readonly accountId?: string
  readonly triggerReason: string
  readonly kycScore: number
  readonly creditScore: number
  readonly tenureScore: number
  readonly penaltyFlags: number
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly assignedOverdraftLimit: Money
  readonly evaluatedAt: Date
}

export interface ElNrpSnapshotRecord {
  readonly riskProfileId: string
  readonly userId: string
  readonly accountId: string
  readonly billingCycle: string
  readonly probabilityOfDefault: string
  readonly exposureAtDefault: Money
  readonly lossGivenDefault: string
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
  readonly overdraftSuspended: boolean
  readonly evaluatedAt: Date
}

/**
 * Persistence port owned by the risk bounded context (maps to risk_schema tables).
 */
export interface RiskProfileRepositoryPort {
  findByUserId(userId: string): Promise<RiskProfileAggregate | null>
  save(profile: RiskProfileAggregate, expectedVersion?: number): Promise<void>
  recordEvaluation(record: RiskEvaluationRecord): Promise<void>
  recordElNrpSnapshot(record: ElNrpSnapshotRecord): Promise<void>
}
