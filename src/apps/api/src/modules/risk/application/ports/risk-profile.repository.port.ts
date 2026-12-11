import type { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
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

/** One account's share of a customer's billing-cycle EL/NRP (one `el_nrp_snapshots` row). */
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
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly consecutiveNegativeCycles: number
}

/**
 * Persistence port owned by the risk bounded context (maps to risk_schema tables).
 * Methods taking a {@link TransactionContext} run inside the caller's risk unit of work.
 */
export interface RiskProfileRepositoryPort {
  findByUserId(userId: string): Promise<RiskProfileAggregate | null>
  /** Loads the profile and row-locks it (`FOR UPDATE`) for the rest of `tx`. */
  findByUserIdForUpdate(
    tx: TransactionContext,
    userId: string,
  ): Promise<RiskProfileAggregate | null>
  /**
   * Inserts a new profile, or (with `expectedVersion`) updates it only if the stored version
   * still matches; zero rows updated → `ERR_CONCURRENT_TX_CONFLICT`.
   */
  save(
    profile: RiskProfileAggregate,
    expectedVersion?: number,
    tx?: TransactionContext,
  ): Promise<void>
  recordEvaluation(record: RiskEvaluationRecord, tx?: TransactionContext): Promise<void>
  /** Append-only insert; a second row for the same account and cycle is a rolled-back error. */
  recordElNrpSnapshots(
    tx: TransactionContext,
    records: readonly ElNrpSnapshotRecord[],
  ): Promise<void>
  findElNrpSnapshots(
    tx: TransactionContext,
    riskProfileId: string,
    billingCycle: string,
  ): Promise<readonly ElNrpSnapshotRecord[]>
}
