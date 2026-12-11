import { Inject, Injectable } from '@nestjs/common'
import { elNrpSnapshots, riskEvaluations, trustProfiles } from '@workspace/database/risk'
import { and, eq } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  ElNrpSnapshotRecord,
  RiskEvaluationRecord,
  RiskProfileRepositoryPort,
} from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { TrustProfileRow } from '@workspace/database/risk'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

const CONCURRENT_CONFLICT_SQLSTATES = new Set(['55P03', '40P01', '40001', '23505'])

function extractSqlState(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  const direct = (error as { code?: unknown }).code
  if (typeof direct === 'string') {
    return direct
  }
  const cause = (error as { cause?: unknown }).cause
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code
    if (typeof causeCode === 'string') {
      return causeCode
    }
  }
  return undefined
}

function mapDatabaseError(error: unknown): never {
  if (error instanceof DomainError) {
    throw error
  }
  const sqlState = extractSqlState(error)
  if (sqlState !== undefined && CONCURRENT_CONFLICT_SQLSTATES.has(sqlState)) {
    throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
  }
  throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
}

function toAggregate(row: TrustProfileRow): RiskProfileAggregate {
  const trustScore = TrustScore.calculate({
    kycScore: row.kycScore,
    creditScore: row.creditScore,
    tenureScore: row.tenureScore,
    penaltyFlags: row.penaltyFlags,
  })

  return RiskProfileAggregate.reconstitute({
    id: row.riskProfileId,
    userId: row.userId,
    trustScore,
    consecutiveNegativeCycles: row.consecutiveNegativeCycles,
    overdraftSuspended: row.overdraftSuspended,
    version: row.version,
    evaluatedAt: row.evaluatedAt,
    updatedAt: row.updatedAt,
  })
}

/**
 * Drizzle ORM persistence adapter for the risk bounded context (ADR 0003).
 * Imports exclusively from @workspace/database/risk to satisfy schema-ownership-risk.
 */
@Injectable()
export class DrizzleRiskProfileRepository implements RiskProfileRepositoryPort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: NodePgDatabase<Record<string, unknown>> | null,
  ) {}

  private requireDb(): NodePgDatabase<Record<string, unknown>> {
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.db
  }

  async findByUserId(userId: string): Promise<RiskProfileAggregate | null> {
    const db = this.requireDb()
    try {
      const [row] = await db
        .select()
        .from(trustProfiles)
        .where(eq(trustProfiles.userId, userId))
        .limit(1)

      return row ? toAggregate(row) : null
    } catch (error) {
      mapDatabaseError(error)
    }
  }

  async save(profile: RiskProfileAggregate, expectedVersion?: number): Promise<void> {
    const db = this.requireDb()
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

      await db
        .insert(trustProfiles)
        .values({
          riskProfileId: profile.id,
          userId: profile.userId,
          ...payload,
        })
        .onConflictDoUpdate({
          target: trustProfiles.riskProfileId,
          set: payload,
        })
    } catch (error) {
      mapDatabaseError(error)
    }
  }

  async recordEvaluation(record: RiskEvaluationRecord): Promise<void> {
    const db = this.requireDb()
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
      mapDatabaseError(error)
    }
  }

  async recordElNrpSnapshot(record: ElNrpSnapshotRecord): Promise<void> {
    const db = this.requireDb()
    const payload = {
      probabilityOfDefault: record.probabilityOfDefault,
      exposureAtDefault: record.exposureAtDefault.toDb(),
      lossGivenDefault: record.lossGivenDefault,
      expectedLoss: record.expectedLoss.toDb(),
      grossProfit: record.grossProfit.toDb(),
      netRiskAdjustedProfit: record.netRiskAdjustedProfit.toDb(),
      overdraftSuspended: record.overdraftSuspended,
      evaluatedAt: record.evaluatedAt,
    }

    try {
      await db
        .insert(elNrpSnapshots)
        .values({
          riskProfileId: record.riskProfileId,
          userId: record.userId,
          accountId: record.accountId,
          billingCycle: record.billingCycle,
          ...payload,
        })
        .onConflictDoUpdate({
          target: [elNrpSnapshots.accountId, elNrpSnapshots.billingCycle],
          set: payload,
        })
    } catch (error) {
      mapDatabaseError(error)
    }
  }
}
