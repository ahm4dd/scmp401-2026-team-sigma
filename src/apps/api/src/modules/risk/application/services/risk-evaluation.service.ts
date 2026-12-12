import { Inject, Injectable } from '@nestjs/common'

import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RISK_UNIT_OF_WORK_TOKEN } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import {
  toAccountOpeningApprovedOutboxMessage,
  toAccountOpeningRejectedOutboxMessage,
  toRiskOutboxMessages,
} from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { RiskMetrics } from '@/modules/risk/domain/value-objects/risk-metrics.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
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
  OnboardCustomerProfileCommand,
  RiskEvaluationPort,
  RiskProfileSnapshot,
} from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type {
  ElNrpSnapshotRecord,
  RiskProfileRepositoryPort,
} from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { RiskUnitOfWorkPort } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

const DEFAULT_ONBOARDING_TRIGGER_REASON = 'CUSTOMER_ONBOARDING'
const DEFAULT_OPENING_TRIGGER_REASON = 'ACCOUNT_OPENING'
const DEFAULT_KYC_REVIEW_TRIGGER_REASON = 'ACCOUNT_OPENING_KYC_REVIEW'
const DEFAULT_RISK_REJECTED_TRIGGER_REASON = 'ACCOUNT_OPENING_RISK_REJECTED'
const MAX_REQUEST_ID_LENGTH = 64
const MAX_TRIGGER_REASON_LENGTH = 64

type AccountOpeningTxOutcome =
  | { readonly status: 'APPROVED'; readonly decision: AccountEligibilityDecision }
  | { readonly status: 'REJECTED'; readonly error: DomainError }

function assertNonEmptyId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${label} must be a non-empty identifier.`)
  }
}

function assertRequestId(requestId: string): void {
  if (requestId.trim().length === 0 || requestId.length > MAX_REQUEST_ID_LENGTH) {
    throw new RangeError('requestId must be 1 to 64 characters for the audit trail.')
  }
}

function assertTriggerReason(triggerReason: string | undefined): void {
  if (
    triggerReason !== undefined &&
    (triggerReason.trim().length === 0 || triggerReason.length > MAX_TRIGGER_REASON_LENGTH)
  ) {
    throw new RangeError('triggerReason must be 1 to 64 characters.')
  }
}

function toProfileSnapshot(profile: RiskProfileAggregate): RiskProfileSnapshot {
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

interface BillingCycleResultHeader {
  readonly riskProfileId: string
  readonly userId: string
  readonly billingCycle: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly newlySuspended: boolean
  readonly replayed: boolean
  readonly evaluatedAt: Date
}

function buildResult(
  header: BillingCycleResultHeader,
  customerMetrics: RiskMetrics,
  snapshots: readonly ElNrpSnapshotRecord[],
): BillingCycleRiskResult {
  return {
    riskProfileId: header.riskProfileId,
    userId: header.userId,
    billingCycle: header.billingCycle,
    trustScore: header.trustScore,
    riskTier: header.riskTier,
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
    consecutiveNegativeCycles: header.consecutiveNegativeCycles,
    overdraftSuspended: header.overdraftSuspended,
    newlySuspended: header.newlySuspended,
    replayed: header.replayed,
    evaluatedAt: header.evaluatedAt,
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

  /**
   * Computes a customer's initial Trust Score (SR-2.1), creates their `trust_profiles` row,
   * appends the initial `risk_evaluations` record, and emits `risk.profile_evaluated` through
   * the transactional outbox in one atomic unit of work.
   */
  async onboardCustomerProfile(
    command: OnboardCustomerProfileCommand,
  ): Promise<RiskProfileSnapshot> {
    assertNonEmptyId(command.userId, 'userId')
    assertRequestId(command.requestId)
    assertTriggerReason(command.triggerReason)

    const trustScore = TrustScore.calculate(command.trustScoreComponents)
    const evaluatedAt = command.evaluatedAt ?? this.clock.now()
    const triggerReason = command.triggerReason ?? DEFAULT_ONBOARDING_TRIGGER_REASON
    const actorId = command.actorId === undefined ? command.userId : command.actorId
    const role = command.actorRole ?? null

    return this.unitOfWork.run(async (tx) => {
      const profile = RiskProfileAggregate.create({
        id: this.idGenerator.nextId(),
        userId: command.userId,
        trustScore,
        evaluatedAt,
        eventId: this.idGenerator.nextId(),
      })

      await this.repository.save(profile, undefined, tx)
      await this.repository.recordEvaluation(
        {
          riskProfileId: profile.id,
          userId: profile.userId,
          triggerReason,
          kycScore: profile.trustScore.kycScore,
          creditScore: profile.trustScore.creditScore,
          tenureScore: profile.trustScore.tenureScore,
          penaltyFlags: profile.trustScore.penaltyFlags,
          trustScore: profile.trustScore.score,
          riskTier: profile.riskTier,
          assignedOverdraftLimit: profile.currentOverdraftLimit,
          evaluatedAt,
        },
        tx,
      )

      await this.outbox.append(
        tx,
        toRiskOutboxMessages(profile.getDomainEvents(), {
          requestId: command.requestId,
          actorId,
          role,
        }),
      )
      profile.clearDomainEvents()

      return toProfileSnapshot(profile)
    })
  }

  /**
   * Evaluates account-opening eligibility (UC-02, SR-2.1..2.3, DR-3), creating or refreshing the
   * customer's trust profile when `trustScoreComponents` are supplied.
   *
   * Runs inside `RiskUnitOfWork` atomically with `OutboxWriter`:
   * - On approval: commits profile (if created/updated), `risk_evaluations`, and outbox events.
   * - On KYC manual-review or risk-threshold rejection (`ERR_KYC_MANUAL_REVIEW_REQUIRED`,
   *   `ERR_RISK_THRESHOLD_EXCEEDED`): commits the profile (if created/updated), the rejection
   *   `risk_evaluations` row, and the `FAILURE` audit/staff-routing outbox event FIRST, then
   *   throws the `DomainError` so the audit trail is never rolled back.
   * - On Savings floor breach (`ERR_MIN_BALANCE_FLOOR`): throws inside the unit of work so the
   *   transaction rolls back with zero persisted mutations.
   */
  async evaluateAccountOpening(
    command: EvaluateAccountOpeningCommand,
    externalTx?: TransactionContext,
  ): Promise<AccountEligibilityDecision> {
    assertNonEmptyId(command.userId, 'userId')
    assertRequestId(command.requestId)
    assertTriggerReason(command.triggerReason)

    const initialTrustScore =
      command.trustScoreComponents === undefined
        ? undefined
        : TrustScore.calculate(command.trustScoreComponents)
    const evaluatedAt = command.evaluatedAt ?? this.clock.now()
    const actorId = command.actorId === undefined ? command.userId : command.actorId
    const role = command.actorRole ?? null

    if (externalTx !== undefined) {
      const shouldCommitRejectionSeparately = await this.#shouldCommitRejectionOutsideTx(
        command,
        initialTrustScore,
      )
      if (!shouldCommitRejectionSeparately) {
        const txOutcome = await this.#executeAccountOpeningInTx(
          externalTx,
          command,
          initialTrustScore,
          evaluatedAt,
          actorId,
          role,
        )
        if (txOutcome.status === 'REJECTED') {
          throw txOutcome.error
        }
        return txOutcome.decision
      }
    }

    const txOutcome = await this.unitOfWork.run<AccountOpeningTxOutcome>((tx) =>
      this.#executeAccountOpeningInTx(tx, command, initialTrustScore, evaluatedAt, actorId, role),
    )

    if (txOutcome.status === 'REJECTED') {
      throw txOutcome.error
    }

    return txOutcome.decision
  }

  /**
   * Lock-free pre-check used when `evaluateAccountOpening` joins an outer `AccountsService` tx:
   * deterministic DENYs (`!kycVerified`, `CRITICAL` tier, High-risk `CURRENT`, missing profile)
   * run in Risk's own transaction so rejection audit/evaluation rows commit without holding or
   * waiting on an advisory lock inside the caller's rolling-back transaction.
   */
  async #shouldCommitRejectionOutsideTx(
    command: EvaluateAccountOpeningCommand,
    initialTrustScore: TrustScore | undefined,
  ): Promise<boolean> {
    const preCheckProfile = await this.repository.findByUserId(command.userId)
    if (preCheckProfile === null && initialTrustScore === undefined) {
      return true
    }
    if (preCheckProfile !== null && command.trustScoreComponents === undefined) {
      try {
        preCheckProfile.evaluateAccountEligibility({
          accountType: command.accountType,
          kycVerified: command.kycVerified,
          openingDeposit: command.openingDeposit,
        })
      } catch (error) {
        return (
          error instanceof DomainError &&
          (error.code === ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED ||
            error.code === ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)
        )
      }
    }
    return false
  }

  async #executeAccountOpeningInTx(
    tx: TransactionContext,
    command: EvaluateAccountOpeningCommand,
    initialTrustScore: TrustScore | undefined,
    evaluatedAt: Date,
    actorId: string | null,
    role: RoleValue | null,
  ): Promise<AccountOpeningTxOutcome> {
    const existing = await this.repository.findByUserIdForUpdate(tx, command.userId)
    if (existing === null && initialTrustScore === undefined) {
      // Fail closed when no verified risk profile exists (SR-2.1, DR-3): commit the
      // audit & staff-review outbox event first, then throw outside the transaction.
      await this.outbox.append(tx, [
        toAccountOpeningRejectedOutboxMessage({
          eventId: this.idGenerator.nextId(),
          userId: command.userId,
          riskProfileId: null,
          accountId: command.accountId ?? null,
          accountType: command.accountType,
          kycVerified: command.kycVerified,
          openingDeposit: command.openingDeposit,
          trustScore: null,
          riskTier: null,
          reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
          actorId,
          role,
          requestId: command.requestId,
          occurredAt: evaluatedAt,
        }),
      ])
      return {
        status: 'REJECTED',
        error: new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED),
      }
    }

    let profile: RiskProfileAggregate
    if (existing === null) {
      profile = RiskProfileAggregate.create({
        id: this.idGenerator.nextId(),
        userId: command.userId,
        trustScore: initialTrustScore as TrustScore,
        evaluatedAt,
        eventId: this.idGenerator.nextId(),
      })
      await this.repository.save(profile, undefined, tx)
    } else if (command.trustScoreComponents === undefined) {
      profile = existing
    } else {
      const expectedVersion = existing.version
      existing.recalculateTrustScore(
        command.trustScoreComponents,
        evaluatedAt,
        this.idGenerator.nextId(),
      )
      await this.repository.save(existing, expectedVersion, tx)
      profile = existing
    }

    let decision: AccountEligibilityDecision
    try {
      decision = profile.evaluateAccountEligibility({
        accountType: command.accountType,
        kycVerified: command.kycVerified,
        openingDeposit: command.openingDeposit,
      })
    } catch (error) {
      if (
        error instanceof DomainError &&
        (error.code === ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED ||
          error.code === ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)
      ) {
        const rejectionTriggerReason =
          command.triggerReason ??
          (error.code === ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED
            ? DEFAULT_KYC_REVIEW_TRIGGER_REASON
            : DEFAULT_RISK_REJECTED_TRIGGER_REASON)

        await this.repository.recordEvaluation(
          {
            riskProfileId: profile.id,
            userId: profile.userId,
            accountId: command.accountId,
            triggerReason: rejectionTriggerReason,
            kycScore: profile.trustScore.kycScore,
            creditScore: profile.trustScore.creditScore,
            tenureScore: profile.trustScore.tenureScore,
            penaltyFlags: profile.trustScore.penaltyFlags,
            trustScore: profile.trustScore.score,
            riskTier: profile.riskTier,
            assignedOverdraftLimit: Money.zero(),
            evaluatedAt,
          },
          tx,
        )

        await this.outbox.append(tx, [
          ...toRiskOutboxMessages(profile.getDomainEvents(), {
            requestId: command.requestId,
            actorId,
            role,
          }),
          toAccountOpeningRejectedOutboxMessage({
            eventId: this.idGenerator.nextId(),
            userId: profile.userId,
            riskProfileId: profile.id,
            accountId: command.accountId ?? null,
            accountType: command.accountType,
            kycVerified: command.kycVerified,
            openingDeposit: command.openingDeposit,
            trustScore: profile.trustScore.score,
            riskTier: profile.riskTier,
            reasonCode: error.code,
            actorId,
            role,
            requestId: command.requestId,
            occurredAt: evaluatedAt,
          }),
        ])
        profile.clearDomainEvents()
        return { status: 'REJECTED', error }
      }
      throw error
    }

    await this.repository.recordEvaluation(
      {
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
      },
      tx,
    )

    await this.outbox.append(tx, [
      ...toRiskOutboxMessages(profile.getDomainEvents(), {
        requestId: command.requestId,
        actorId,
        role,
      }),
      toAccountOpeningApprovedOutboxMessage({
        eventId: this.idGenerator.nextId(),
        userId: profile.userId,
        riskProfileId: profile.id,
        accountId: command.accountId ?? null,
        accountType: command.accountType,
        openingDeposit: command.openingDeposit,
        decision,
        actorId,
        role,
        requestId: command.requestId,
        occurredAt: evaluatedAt,
      }),
    ])
    profile.clearDomainEvents()

    return { status: 'APPROVED', decision }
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
          trustScore: profile.trustScore.score,
          riskTier: profile.riskTier,
          consecutiveNegativeCycles: outcome.consecutiveNegativeCycles,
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

      return buildResult(
        {
          riskProfileId: profile.id,
          userId: profile.userId,
          billingCycle: billingCycle.value,
          trustScore: profile.trustScore.score,
          riskTier: profile.riskTier,
          consecutiveNegativeCycles: outcome.consecutiveNegativeCycles,
          overdraftSuspended: outcome.overdraftSuspended,
          newlySuspended: outcome.newlySuspended,
          replayed: false,
          evaluatedAt,
        },
        outcome.customerMetrics,
        snapshots,
      )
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
      lossGivenDefault: first.lossGivenDefault,
      exposureAtDefault,
      grossProfit,
    })

    // Reconstruct point-in-time cycle output exclusively from the immutable stored snapshot row.
    return buildResult(
      {
        riskProfileId: first.riskProfileId,
        userId: first.userId,
        billingCycle: billingCycle.value,
        trustScore: first.trustScore,
        riskTier: first.riskTier,
        consecutiveNegativeCycles: first.consecutiveNegativeCycles,
        overdraftSuspended: first.overdraftSuspended,
        newlySuspended: false,
        replayed: true,
        evaluatedAt: first.evaluatedAt,
      },
      customerMetrics,
      snapshots,
    )
  }

  async getRiskProfileByUserId(userId: string): Promise<RiskProfileSnapshot | null> {
    const profile = await this.repository.findByUserId(userId)
    if (!profile) {
      return null
    }

    return toProfileSnapshot(profile)
  }
}
