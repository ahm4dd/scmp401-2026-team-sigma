import { Inject, Injectable } from '@nestjs/common'
import { elNrpSnapshots, riskEvaluations, trustProfiles } from '@workspace/database/risk'
import { and, asc, eq, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  ElNrpSnapshotRecord,
  RiskEvaluationRecord,
  RiskProfileRepositoryPort,
} from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { ElNrpSnapshotRow, TrustProfileRow } from '@workspace/database/risk'

function toAggregate(row: TrustProfileRow): RiskProfileAggregate {
  const trustScore = TrustScore.reconstitute({
    kycScore: row.kycScore,
    creditScore: row.creditScore,
    tenureScore: row.tenureScore,
    penaltyFlags: row.penaltyFlags,
    score: row.trustScore,
    tier: row.riskTier,
    probabilityOfDefault: row.probabilityOfDefault,
  })

  return RiskProfileAggregate.reconstitute({
    id: row.riskProfileId,
    userId: row.userId,
    trustScore,
    lossGivenDefault: row.lossGivenDefault,
    consecutiveNegativeCycles: row.consecutiveNegativeCycles,
    overdraftSuspended: row.overdraftSuspended,
    version: row.version,
    evaluatedAt: row.evaluatedAt,
    updatedAt: row.updatedAt,
    lastEvaluatedCycle:
      row.lastEvaluatedCycle === null ? null : BillingCycle.parse(row.lastEvaluatedCycle),
  })
}

function toSnapshotRecord(row: ElNrpSnapshotRow): ElNrpSnapshotRecord {
  return {
    riskProfileId: row.riskProfileId,
    userId: row.userId,
    accountId: row.accountId,
    billingCycle: row.billingCycle,
    probabilityOfDefault: row.probabilityOfDefault,
    exposureAtDefault: Money.fromDb(row.exposureAtDefault),
    lossGivenDefault: row.lossGivenDefault,
    expectedLoss: Money.fromDb(row.expectedLoss),
    grossProfit: Money.fromDb(row.grossProfit),
    netRiskAdjustedProfit: Money.fromDb(row.netRiskAdjustedProfit),
    overdraftSuspended: row.overdraftSuspended,
    evaluatedAt: row.evaluatedAt,
    trustScore: row.trustScore,
    riskTier: row.riskTier,
    consecutiveNegativeCycles: row.consecutiveNegativeCycles,
  }
}

/**
 * Drizzle ORM persistence adapter for the risk bounded context (ADR 0003).
 * Imports exclusively from @workspace/database/risk to satisfy schema-ownership-risk.
 * Methods given a TransactionContext run on the caller's open transaction.
 *
 * SQLSTATE mapping (ADR 0007, delegated to {@link toPersistenceError}):
 * - `55P03` (lock_not_available), `40P01` (deadlock_detected), `40001` (serialization_failure)
 *   → `ERR_CONCURRENT_TX_CONFLICT` (`409`).
 * - `23505` (unique_violation, e.g. `uq_trust_profiles_user_id`, `trust_profiles_pkey`,
 *   `uq_el_nrp_snapshots_account_cycle`) → `ERR_TX_ROLLBACK` (`500`). ADR 0004/0007 reserve
 *   `23505` for the idempotency replay path only, never concurrency conflicts.
 * - Any other driver error → `ERR_TX_ROLLBACK` (`500`).
 */
@Injectable()
export class DrizzleRiskProfileRepository implements RiskProfileRepositoryPort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: DrizzleExecutor | null,
  ) {}

  private executor(tx?: TransactionContext): DrizzleExecutor {
    if (tx !== undefined) {
      return drizzleExecutorOf(tx)
    }
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.db
  }

  async findByUserId(userId: string): Promise<RiskProfileAggregate | null> {
    const db = this.executor()
    try {
      const [row] = await db
        .select()
        .from(trustProfiles)
        .where(eq(trustProfiles.userId, userId))
        .limit(1)

      return row ? toAggregate(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async #acquireProfileAdvisoryLock(db: DrizzleExecutor, userId: string): Promise<void> {
    // Serialize first-time profile creations per userId at READ COMMITTED (respecting lock_timeout).
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sigma.risk.profile:${userId}`}, 0))`,
    )
  }

  async findByUserIdForUpdate(
    tx: TransactionContext,
    userId: string,
  ): Promise<RiskProfileAggregate | null> {
    const db = this.executor(tx)
    try {
      await this.#acquireProfileAdvisoryLock(db, userId)
      const [row] = await db
        .select()
        .from(trustProfiles)
        .where(eq(trustProfiles.userId, userId))
        .limit(1)
        .for('update')

      return row ? toAggregate(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async save(
    profile: RiskProfileAggregate,
    expectedVersion?: number,
    tx?: TransactionContext,
  ): Promise<void> {
    const db = this.executor(tx)
    const payload = {
      trustScore: profile.trustScore.score,
      riskTier: profile.riskTier,
      kycScore: profile.trustScore.kycScore,
      creditScore: profile.trustScore.creditScore,
      tenureScore: profile.trustScore.tenureScore,
      penaltyFlags: profile.trustScore.penaltyFlags,
      probabilityOfDefault: profile.probabilityOfDefault,
      lossGivenDefault: profile.lossGivenDefault,
      consecutiveNegativeCycles: profile.consecutiveNegativeCycles,
      overdraftSuspended: profile.overdraftSuspended,
      lastEvaluatedCycle: profile.lastEvaluatedCycle?.value ?? null,
      version: profile.version,
      evaluatedAt: profile.evaluatedAt,
      updatedAt: profile.updatedAt,
    }

    try {
      if (expectedVersion !== undefined) {
        const updated = await db
          .update(trustProfiles)
          .set(payload)
          .where(
            and(
              eq(trustProfiles.riskProfileId, profile.id),
              eq(trustProfiles.version, expectedVersion),
            ),
          )
          .returning({ riskProfileId: trustProfiles.riskProfileId })

        if (updated.length === 0) {
          throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
        }
        return
      }

      if (tx !== undefined) {
        await this.#acquireProfileAdvisoryLock(db, profile.userId)
      }

      // Plain INSERT (no upsert): duplicate user_id (`uq_trust_profiles_user_id`) or duplicate
      // risk_profile_id (`trust_profiles_pkey`) raises SQLSTATE 23505 -> ERR_TX_ROLLBACK.
      await db.insert(trustProfiles).values({
        riskProfileId: profile.id,
        userId: profile.userId,
        ...payload,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async recordEvaluation(record: RiskEvaluationRecord, tx?: TransactionContext): Promise<void> {
    const db = this.executor(tx)
    try {
      await db.insert(riskEvaluations).values({
        riskProfileId: record.riskProfileId,
        userId: record.userId,
        accountId: record.accountId ?? null,
        triggerReason: record.triggerReason,
        kycScore: record.kycScore,
        creditScore: record.creditScore,
        tenureScore: record.tenureScore,
        penaltyFlags: record.penaltyFlags,
        trustScore: record.trustScore,
        riskTier: record.riskTier,
        assignedOverdraftLimit: record.assignedOverdraftLimit.toDb(),
        evaluatedAt: record.evaluatedAt,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async recordElNrpSnapshots(
    tx: TransactionContext,
    records: readonly ElNrpSnapshotRecord[],
  ): Promise<void> {
    if (records.length === 0) {
      return
    }
    const db = this.executor(tx)
    try {
      // Plain INSERT (no upsert): the per-cycle no-op makes a second row for the same
      // (account, cycle) a bug, and uq_el_nrp_snapshots_account_cycle must surface it.
      await db.insert(elNrpSnapshots).values(
        records.map((record) => ({
          riskProfileId: record.riskProfileId,
          userId: record.userId,
          accountId: record.accountId,
          billingCycle: record.billingCycle,
          probabilityOfDefault: record.probabilityOfDefault,
          exposureAtDefault: record.exposureAtDefault.toDb(),
          lossGivenDefault: record.lossGivenDefault,
          expectedLoss: record.expectedLoss.toDb(),
          grossProfit: record.grossProfit.toDb(),
          netRiskAdjustedProfit: record.netRiskAdjustedProfit.toDb(),
          overdraftSuspended: record.overdraftSuspended,
          evaluatedAt: record.evaluatedAt,
          trustScore: record.trustScore,
          riskTier: record.riskTier,
          consecutiveNegativeCycles: record.consecutiveNegativeCycles,
        })),
      )
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findElNrpSnapshots(
    tx: TransactionContext,
    riskProfileId: string,
    billingCycle: string,
  ): Promise<readonly ElNrpSnapshotRecord[]> {
    const db = this.executor(tx)
    try {
      const rows = await db
        .select()
        .from(elNrpSnapshots)
        .where(
          and(
            eq(elNrpSnapshots.riskProfileId, riskProfileId),
            eq(elNrpSnapshots.billingCycle, billingCycle),
          ),
        )
        .orderBy(asc(elNrpSnapshots.accountId))

      return rows.map((row) => toSnapshotRecord(row))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
