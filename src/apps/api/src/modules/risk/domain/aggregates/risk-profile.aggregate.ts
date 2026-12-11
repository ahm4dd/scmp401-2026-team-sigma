import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import {
  AML_REPORTING_THRESHOLD,
  CURRENT_ANNUAL_INTEREST_RATE,
  CURRENT_MIN_BALANCE_FLOOR,
  LOSS_GIVEN_DEFAULT,
  NEGATIVE_NRP_SUSPENSION_CYCLES,
  SAVINGS_ANNUAL_INTEREST_RATE,
  SAVINGS_MIN_BALANCE_FLOOR,
} from '@/modules/risk/domain/risk.constants.js'
import { RiskMetrics } from '@/modules/risk/domain/value-objects/risk-metrics.vo.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { TrustScoreComponentsInput } from '@/modules/risk/domain/value-objects/trust-score.vo.js'

export type RiskAccountType = 'CURRENT' | 'SAVINGS'

export interface CreateRiskProfileProps {
  readonly id: string
  readonly userId: string
  readonly trustScore: TrustScore
  readonly evaluatedAt?: Date
}

export interface ReconstituteRiskProfileProps {
  readonly id: string
  readonly userId: string
  readonly trustScore: TrustScore
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly version: number
  readonly evaluatedAt: Date
  readonly updatedAt: Date
}

export interface AccountEligibilityInput {
  readonly accountType: RiskAccountType
  readonly kycVerified: boolean
  readonly openingDeposit?: Money
}

export interface AccountEligibilityOutcome {
  readonly eligible: true
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly overdraftSuspended: boolean
}

export interface BillingCycleEvaluationInput {
  readonly balance: Money
  readonly pendingUnsettledDebits: Money
  readonly grossProfit: Money
  readonly evaluatedAt: Date
  readonly accountId?: string
  readonly billingCycle?: string
}

export interface BillingCycleEvaluationOutcome {
  readonly metrics: RiskMetrics
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly newlySuspended: boolean
}

export interface AmlThresholdCheckResult {
  readonly amlFlagged: boolean
  readonly threshold: Money
}

function assertNonEmptyId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${label} must be a non-empty identifier.`)
  }
}

/**
 * Full DDD aggregate root owning customer trust scoring, risk-tiered account eligibility,
 * EL/NRP billing-cycle governance, and overdraft suspension state (SR-2.1..2.4, DR-3).
 */
export class RiskProfileAggregate extends BaseAggregateRoot {
  readonly #id: string
  readonly #userId: string
  #trustScore: TrustScore
  #consecutiveNegativeCycles: number
  #overdraftSuspended: boolean
  #version: number
  #evaluatedAt: Date
  #updatedAt: Date

  private constructor(props: ReconstituteRiskProfileProps) {
    super()
    assertNonEmptyId(props.id, 'riskProfileId')
    assertNonEmptyId(props.userId, 'userId')
    if (!Number.isInteger(props.consecutiveNegativeCycles) || props.consecutiveNegativeCycles < 0) {
      throw new RangeError('consecutiveNegativeCycles must be a non-negative integer.')
    }
    if (!Number.isInteger(props.version) || props.version < 1) {
      throw new RangeError('version must be a positive integer.')
    }

    this.#id = props.id
    this.#userId = props.userId
    this.#trustScore = props.trustScore
    this.#consecutiveNegativeCycles = props.consecutiveNegativeCycles
    this.#overdraftSuspended = props.overdraftSuspended
    this.#version = props.version
    this.#evaluatedAt = props.evaluatedAt
    this.#updatedAt = props.updatedAt
  }

  static create(props: CreateRiskProfileProps): RiskProfileAggregate {
    const timestamp = props.evaluatedAt ?? new Date()
    const profile = new RiskProfileAggregate({
      id: props.id,
      userId: props.userId,
      trustScore: props.trustScore,
      consecutiveNegativeCycles: 0,
      overdraftSuspended: false,
      version: 1,
      evaluatedAt: timestamp,
      updatedAt: timestamp,
    })

    profile.addDomainEvent(
      new RiskEvaluatedEvent({
        riskProfileId: profile.#id,
        userId: profile.#userId,
        trustScore: profile.#trustScore.score,
        riskTier: profile.#trustScore.tier,
        probabilityOfDefault: profile.#trustScore.probabilityOfDefault,
        evaluatedAt: timestamp,
      }),
    )

    return profile
  }

  static reconstitute(props: ReconstituteRiskProfileProps): RiskProfileAggregate {
    return new RiskProfileAggregate(props)
  }

  static evaluateAmlThreshold(amount: Money): AmlThresholdCheckResult {
    const threshold = Money.fromDb(AML_REPORTING_THRESHOLD)
    return {
      amlFlagged: amount.gte(threshold),
      threshold,
    }
  }

  get id(): string {
    return this.#id
  }

  get userId(): string {
    return this.#userId
  }

  get trustScore(): TrustScore {
    return this.#trustScore
  }

  get riskTier(): RiskTierValue {
    return this.#trustScore.tier
  }

  get probabilityOfDefault(): string {
    return this.#trustScore.probabilityOfDefault
  }

  get lossGivenDefault(): string {
    return LOSS_GIVEN_DEFAULT
  }

  get consecutiveNegativeCycles(): number {
    return this.#consecutiveNegativeCycles
  }

  get overdraftSuspended(): boolean {
    return this.#overdraftSuspended
  }

  get version(): number {
    return this.#version
  }

  get evaluatedAt(): Date {
    return this.#evaluatedAt
  }

  get updatedAt(): Date {
    return this.#updatedAt
  }

  /**
   * Evaluates risk eligibility and assigns account limits for account opening (UC-02, SR-2.1..2.3, DR-3).
   */
  evaluateAccountEligibility(input: AccountEligibilityInput): AccountEligibilityOutcome {
    if (this.#trustScore.tier === RiskTier.CRITICAL) {
      throw new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
    }

    if (input.accountType === 'CURRENT') {
      if (this.#trustScore.tier === RiskTier.HIGH) {
        throw new DomainError(ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)
      }
      if (!input.kycVerified) {
        throw new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
      }

      const overdraftLimit = this.#overdraftSuspended
        ? Money.zero()
        : this.#trustScore.currentOverdraftLimit

      return {
        eligible: true,
        trustScore: this.#trustScore.score,
        riskTier: this.#trustScore.tier,
        overdraftLimit,
        minBalanceFloor: Money.fromDb(CURRENT_MIN_BALANCE_FLOOR),
        interestRate: CURRENT_ANNUAL_INTEREST_RATE,
        overdraftSuspended: this.#overdraftSuspended,
      }
    }

    const savingsFloor = Money.fromDb(SAVINGS_MIN_BALANCE_FLOOR)
    if (input.openingDeposit !== undefined && input.openingDeposit.lt(savingsFloor)) {
      throw new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    }

    return {
      eligible: true,
      trustScore: this.#trustScore.score,
      riskTier: this.#trustScore.tier,
      overdraftLimit: Money.zero(),
      minBalanceFloor: savingsFloor,
      interestRate: SAVINGS_ANNUAL_INTEREST_RATE,
      overdraftSuspended: this.#overdraftSuspended,
    }
  }

  /**
   * Evaluates one UTC calendar-month billing cycle's EL and NRP (SR-2.4).
   *
   * Two consecutive negative-NRP cycles suspend overdraft privileges (L_max -> 0) and emit
   * OverdraftSuspendedEvent. A subsequent non-negative cycle resets the negative streak to 0,
   * while lifting overdraftSuspended requires explicit staff compliance review rather than
   * silent automatic unsuspension.
   */
  evaluateBillingCycle(input: BillingCycleEvaluationInput): BillingCycleEvaluationOutcome {
    const metrics = RiskMetrics.calculate({
      riskTier: this.#trustScore.tier,
      balance: input.balance,
      pendingUnsettledDebits: input.pendingUnsettledDebits,
      grossProfit: input.grossProfit,
    })

    let newlySuspended = false
    if (metrics.isNegativeNrp()) {
      this.#consecutiveNegativeCycles += 1
      if (
        this.#consecutiveNegativeCycles >= NEGATIVE_NRP_SUSPENSION_CYCLES &&
        !this.#overdraftSuspended
      ) {
        this.#overdraftSuspended = true
        newlySuspended = true
        this.addDomainEvent(
          new OverdraftSuspendedEvent({
            riskProfileId: this.#id,
            userId: this.#userId,
            accountId: input.accountId,
            billingCycle: input.billingCycle,
            consecutiveNegativeCycles: this.#consecutiveNegativeCycles,
            netRiskAdjustedProfit: metrics.netRiskAdjustedProfit,
            evaluatedAt: input.evaluatedAt,
          }),
        )
      }
    } else {
      this.#consecutiveNegativeCycles = 0
    }

    this.#version += 1
    this.#evaluatedAt = input.evaluatedAt
    this.#updatedAt = input.evaluatedAt

    this.addDomainEvent(
      new RiskEvaluatedEvent({
        riskProfileId: this.#id,
        userId: this.#userId,
        trustScore: this.#trustScore.score,
        riskTier: this.#trustScore.tier,
        probabilityOfDefault: this.#trustScore.probabilityOfDefault,
        evaluatedAt: input.evaluatedAt,
      }),
    )

    return {
      metrics,
      consecutiveNegativeCycles: this.#consecutiveNegativeCycles,
      overdraftSuspended: this.#overdraftSuspended,
      newlySuspended,
    }
  }

  /**
   * Recomputes the customer's Trust Score and Risk Tier from updated components (SR-2.1).
   */
  recalculateTrustScore(input: TrustScoreComponentsInput, evaluatedAt: Date = new Date()): void {
    this.#trustScore = TrustScore.calculate(input)
    this.#version += 1
    this.#evaluatedAt = evaluatedAt
    this.#updatedAt = evaluatedAt

    this.addDomainEvent(
      new RiskEvaluatedEvent({
        riskProfileId: this.#id,
        userId: this.#userId,
        trustScore: this.#trustScore.score,
        riskTier: this.#trustScore.tier,
        probabilityOfDefault: this.#trustScore.probabilityOfDefault,
        evaluatedAt,
      }),
    )
  }

  /**
   * Pure DR-3 AML reporting threshold check (>= $10,000.00).
   */
  checkAmlThreshold(amount: Money): AmlThresholdCheckResult {
    return RiskProfileAggregate.evaluateAmlThreshold(amount)
  }
}
