import { Inject, Injectable } from '@nestjs/common'

import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RISK_UNIT_OF_WORK_TOKEN } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import { toRiskOutboxMessages } from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { RiskMetrics } from '@/modules/risk/domain/value-objects/risk-metrics.vo.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type {
  AccountEligibilityDecision,
  BillingCycleRiskResult,
  EvaluateAccountOpeningCommand,
  EvaluateBillingCycleCommand,
  RiskEvaluationPort,
  RiskProfileSnapshot,
} from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type {
  ElNrpSnapshotRecord,
  RiskProfileRepositoryPort,
} from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { RiskUnitOfWorkPort } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import type { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const DEFAULT_OPENING_TRIGGER_REASON = 'ACCOUNT_OPENING'
const MAX_REQUEST_ID_LENGTH = 64

function assertRequestId(requestId: string): void {
  if (requestId.trim().length === 0 || requestId.length > MAX_REQUEST_ID_LENGTH) {
    throw new DomainError(
      ErrorCode.ERR_VALIDATION_FAILED,
      'requestId must be 1 to 64 characters for the audit trail.',
    )
  }
}

function buildResult(
  profile: RiskProfileAggregate,
  billingCycle: BillingCycle,
  customerMetrics: RiskMetrics,
  snapshots: readonly ElNrpSnapshotRecord[],
  flags: { newlySuspended: boolean; replayed: boolean; evaluatedAt: Date },
): BillingCycleRiskResult {
  return {
    riskProfileId: profile.id,
    userId: profile.userId,
    billingCycle: billingCycle.value,
    trustScore: profile.trustScore.score,
    riskTier: profile.riskTier,
    probabilityOfDefault: customerMetrics.pd,
    exposureAtDefault: customerMetrics.ead,
    lossGivenDefault: customerMetrics.lgd,
    expectedLoss: customerMetrics.expectedLoss,
    grossProfit: customerMetrics.grossProfit,
    netRiskAdjustedProfit: customerMetrics.netRiskAdjustedProfit,
    accounts: snapshots.map((snapshot) => ({
      accountId: snapshot.accountId,
      exposureAtDefault: snapshot.exposureAtDefault,
      expectedLoss: snapshot.expectedLoss,
      grossProfit: snapshot.grossProfit,
      netRiskAdjustedProfit: snapshot.netRiskAdjustedProfit,
    })),
    consecutiveNegativeCycles: profile.consecutiveNegativeCycles,
    overdraftSuspended: profile.overdraftSuspended,
    newlySuspended: flags.newlySuspended,
    replayed: flags.replayed,
    evaluatedAt: flags.evaluatedAt,
  }
}

@Injectable()
export class RiskEvaluationService implements RiskEvaluationPort {
  constructor(
    @Inject(RISK_PROFILE_REPOSITORY_TOKEN)
    private readonly repository: RiskProfileRepositoryPort,
    @Inject(RISK_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: RiskUnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outbox: OutboxWriterPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async evaluateAccountOpening(
    command: EvaluateAccountOpeningCommand,
  ): Promise<AccountEligibilityDecision> {
    const profile = await this.repository.findByUserId(command.userId)
    if (!profile) {
      // Fail closed when no verified risk profile exists (SR-2.1, DR-3).
      throw new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
    }

    const decision = profile.evaluateAccountEligibility({
      accountType: command.accountType,
      kycVerified: command.kycVerified,
      openingDeposit: command.openingDeposit,
    })

    const evaluatedAt = command.evaluatedAt ?? this.clock.now()
    await this.repository.recordEvaluation({
      riskProfileId: profile.id,
      userId: profile.userId,
      accountId: command.accountId,
      triggerReason: command.triggerReason ?? DEFAULT_OPENING_TRIGGER_REASON,
      kycScore: profile.trustScore.kycScore,
      creditScore: profile.trustScore.creditScore,
      tenureScore: profile.trustScore.tenureScore,
      penaltyFlags: profile.trustScore.penaltyFlags,
      trustScore: decision.trustScore,
      riskTier: decision.riskTier,
      assignedOverdraftLimit: decision.overdraftLimit,
      evaluatedAt,
    })

    return decision
  }

  /**
   * Evaluates one customer for one UTC calendar-month billing cycle (SR-2.4), atomically.
   *
   * load (row-locked) → profile.evaluateBillingCycle() → save (optimistic version) + snapshot
   * rows + outbox events for the aggregate's domain events, all inside one risk unit of work.
   * Any failure rolls the whole cycle back, so the streak never advances without its snapshots
   * and its audit event, and a retry is safe. Re-sending an already-evaluated cycle returns the
   * stored result and writes nothing.
   */
  async evaluateBillingCycle(
    command: EvaluateBillingCycleCommand,
  ): Promise<BillingCycleRiskResult> {
    const billingCycle = BillingCycle.parse(command.billingCycle)
    assertRequestId(command.requestId)
    const evaluatedAt = command.evaluatedAt ?? this.clock.now()

    return this.unitOfWork.run(async (tx) => {
      const profile = await this.repository.findByUserIdForUpdate(tx, command.userId)
      if (!profile) {
        throw new DomainError(ErrorCode.ERR_NOT_FOUND)
      }

      const expectedVersion = profile.version
      const outcome = profile.evaluateBillingCycle({
        billingCycle,
        accounts: command.accounts,
        evaluatedAt,
        idGenerator: this.idGenerator,
      })

      if (outcome.status === 'ALREADY_EVALUATED') {
        return this.#replayStoredCycle(tx, profile, billingCycle)
      }

      const snapshots = outcome.accountMetrics.map(
        ({ accountId, metrics }): ElNrpSnapshotRecord => ({
          riskProfileId: profile.id,
          userId: profile.userId,
          accountId,
          billingCycle: billingCycle.value,
          probabilityOfDefault: metrics.pd,
          exposureAtDefault: metrics.ead,
          lossGivenDefault: metrics.lgd,
          expectedLoss: metrics.expectedLoss,
          grossProfit: metrics.grossProfit,
          netRiskAdjustedProfit: metrics.netRiskAdjustedProfit,
          overdraftSuspended: outcome.overdraftSuspended,
          evaluatedAt,
        }),
      )

      await this.repository.save(profile, expectedVersion, tx)
      await this.repository.recordElNrpSnapshots(tx, snapshots)

      // Publish before clearing: the events commit with the state change or not at all.
      await this.outbox.append(
        tx,
        toRiskOutboxMessages(profile.getDomainEvents(), command.requestId),
      )
      profile.clearDomainEvents()

      return buildResult(profile, billingCycle, outcome.customerMetrics, snapshots, {
        newlySuspended: outcome.newlySuspended,
        replayed: false,
        evaluatedAt,
      })
    })
  }

  async #replayStoredCycle(
    tx: TransactionContext,
    profile: RiskProfileAggregate,
    billingCycle: BillingCycle,
  ): Promise<BillingCycleRiskResult> {
    const snapshots = await this.repository.findElNrpSnapshots(tx, profile.id, billingCycle.value)
    const [first] = snapshots
    if (first === undefined) {
      // An earlier month that was skipped: it can no longer be evaluated out of order.
      throw new DomainError(
        ErrorCode.ERR_NOT_FOUND,
        'No risk evaluation is recorded for this billing cycle.',
      )
    }

    let exposureAtDefault = Money.zero()
    let grossProfit = Money.zero()
    for (const snapshot of snapshots) {
      exposureAtDefault = exposureAtDefault.plus(snapshot.exposureAtDefault)
      grossProfit = grossProfit.plus(snapshot.grossProfit)
    }
    const customerMetrics = RiskMetrics.fromExposure({
      probabilityOfDefault: first.probabilityOfDefault,
      exposureAtDefault,
      grossProfit,
    })

    return buildResult(profile, billingCycle, customerMetrics, snapshots, {
      newlySuspended: false,
      replayed: true,
      evaluatedAt: first.evaluatedAt,
    })
  }

  async getRiskProfileByUserId(userId: string): Promise<RiskProfileSnapshot | null> {
    const profile = await this.repository.findByUserId(userId)
    if (!profile) {
      return null
    }

    return {
      riskProfileId: profile.id,
      userId: profile.userId,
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
      currentOverdraftLimit: profile.currentOverdraftLimit,
      version: profile.version,
      evaluatedAt: profile.evaluatedAt,
      updatedAt: profile.updatedAt,
      lastEvaluatedCycle: profile.lastEvaluatedCycle?.value ?? null,
    }
  }
}
