import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import {
  LOSS_GIVEN_DEFAULT,
  NEGATIVE_NRP_SUSPENSION_CYCLES,
  SAVINGS_MIN_BALANCE_FLOOR,
} from '@/modules/risk/domain/risk.constants.js'
import { RiskMetrics } from '@/modules/risk/domain/value-objects/risk-metrics.vo.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { TrustScoreComponentsInput } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { IdGenerator } from '@/shared-kernel/domain/id-generator.js'

export interface CreateRiskProfileProps {
  readonly id: string
  readonly userId: string
  readonly trustScore: TrustScore
  readonly evaluatedAt: Date
  readonly eventId: string
}

export interface ReconstituteRiskProfileProps {
  readonly id: string
  readonly userId: string
  readonly trustScore: TrustScore
  readonly lossGivenDefault?: string
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly version: number
  readonly evaluatedAt: Date
  readonly updatedAt: Date
  /** Last billing cycle folded into the NRP streak; `null`/omitted = never evaluated. */
  readonly lastEvaluatedCycle?: BillingCycle | null
}

export interface AccountEligibilityInput {
  readonly accountType: AccountTypeValue
  readonly kycVerified: boolean
  readonly openingDeposit?: Money
}

/**
 * Pure risk-tier eligibility output for account opening (SR-2.1, SR-2.2, SR-2.4, DR-3).
 * Product terms (interest rates and ongoing minimum-balance floors) belong to `accounts`
 * per Rule 01 and are intentionally excluded from the risk context output.
 */
export interface AccountEligibilityOutcome {
  readonly eligible: true
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly overdraftLimit: Money
  readonly overdraftSuspended: boolean
}

/** One of the customer's accounts as it stood at the close of the billing cycle (SR-2.4). */
export interface AccountExposureInput {
  readonly accountId: string
  readonly balance: Money
  readonly pendingUnsettledDebits: Money
  /** GP the account generated over the cycle (overdraft interest/fees, payment fees, spread). */
  readonly grossProfit: Money
}

export interface BillingCycleEvaluationInput {
  readonly billingCycle: BillingCycle
  /** Every account the customer holds; EAD and GP are summed across them. Must be non-empty. */
  readonly accounts: readonly AccountExposureInput[]
  readonly evaluatedAt: Date
  readonly idGenerator: IdGenerator
}

export interface AccountCycleMetrics {
  readonly accountId: string
  readonly metrics: RiskMetrics
}

/** The cycle is not after the last evaluated one: nothing changed (idempotent no-op). */
export interface BillingCycleAlreadyEvaluated {
  readonly status: 'ALREADY_EVALUATED'
  readonly lastEvaluatedCycle: BillingCycle
}

export interface BillingCycleEvaluated {
  readonly status: 'EVALUATED'
  /** Per-customer EL/NRP that drives the suspension decision. */
  readonly customerMetrics: RiskMetrics
  /** Per-account breakdown (same PD) persisted as EL/NRP snapshot rows. */
  readonly accountMetrics: readonly AccountCycleMetrics[]
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly newlySuspended: boolean
}

export type BillingCycleEvaluationOutcome = BillingCycleAlreadyEvaluated | BillingCycleEvaluated

const UNIT_DECIMAL_PATTERN = /^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/u

function assertNonEmptyId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${label} must be a non-empty identifier.`)
  }
}

/**
 * Fails closed on an empty or duplicated account list: silently evaluating "no accounts" would
 * yield NRP = 0 and reset a negative streak, and a duplicate would double-count exposure.
 */
function assertDistinctAccounts(accounts: readonly AccountExposureInput[]): void {
  if (accounts.length === 0) {
    throw new RangeError('Billing-cycle evaluation requires at least one customer account.')
  }
  const seen = new Set<string>()
  for (const { accountId } of accounts) {
    if (accountId.trim().length === 0 || seen.has(accountId)) {
      throw new RangeError('Billing-cycle accounts must have distinct, non-empty account IDs.')
    }
    seen.add(accountId)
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
  readonly #lossGivenDefault: string
  #consecutiveNegativeCycles: number
  #overdraftSuspended: boolean
  #version: number
  #evaluatedAt: Date
  #updatedAt: Date
  #lastEvaluatedCycle: BillingCycle | null

  private constructor(props: ReconstituteRiskProfileProps) {
    super()
    assertNonEmptyId(props.id, 'riskProfileId')
    assertNonEmptyId(props.userId, 'userId')
    const lossGivenDefault = props.lossGivenDefault ?? LOSS_GIVEN_DEFAULT
    if (!UNIT_DECIMAL_PATTERN.test(lossGivenDefault)) {
      throw new RangeError(
        'lossGivenDefault must be a decimal string between 0 and 1 with up to 4 decimal places.',
      )
    }
    if (!Number.isInteger(props.consecutiveNegativeCycles) || props.consecutiveNegativeCycles < 0) {
      throw new RangeError('consecutiveNegativeCycles must be a non-negative integer.')
    }
    if (!Number.isInteger(props.version) || props.version < 1) {
      throw new RangeError('version must be a positive integer.')
    }

    this.#id = props.id
    this.#userId = props.userId
    this.#trustScore = props.trustScore
    this.#lossGivenDefault = lossGivenDefault
    this.#consecutiveNegativeCycles = props.consecutiveNegativeCycles
    this.#overdraftSuspended = props.overdraftSuspended
    this.#version = props.version
    this.#evaluatedAt = props.evaluatedAt
    this.#updatedAt = props.updatedAt
    this.#lastEvaluatedCycle = props.lastEvaluatedCycle ?? null
  }

  static create(props: CreateRiskProfileProps): RiskProfileAggregate {
    const timestamp = props.evaluatedAt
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
        eventId: props.eventId,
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
    return this.#lossGivenDefault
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

  get lastEvaluatedCycle(): BillingCycle | null {
    return this.#lastEvaluatedCycle
  }

  /** Effective Current Account L_max: the tier limit, or $0.00 while suspended (SR-2.4). */
  get currentOverdraftLimit(): Money {
    return this.#overdraftSuspended ? Money.zero() : this.#trustScore.currentOverdraftLimit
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

      const overdraftLimit = this.currentOverdraftLimit

      return {
        eligible: true,
        trustScore: this.#trustScore.score,
        riskTier: this.#trustScore.tier,
        overdraftLimit,
        overdraftSuspended: this.#overdraftSuspended,
      }
    }

    // UC-02 4a, SR-2.3: SAVINGS requires an opening deposit >= $100.00.
    const savingsFloor = Money.fromDb(SAVINGS_MIN_BALANCE_FLOOR)
    if (input.openingDeposit === undefined || input.openingDeposit.lt(savingsFloor)) {
      throw new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    }

    return {
      eligible: true,
      trustScore: this.#trustScore.score,
      riskTier: this.#trustScore.tier,
      overdraftLimit: Money.zero(),
      overdraftSuspended: this.#overdraftSuspended,
    }
  }

  /**
   * Evaluates one customer for one UTC calendar-month billing cycle (SR-2.4, frozen policy #7).
   *
   * - EL/NRP are per customer: EAD and GP are summed across all of the customer's accounts.
   * - Idempotent per cycle: a cycle that is not after `lastEvaluatedCycle` is a no-op
   *   (`ALREADY_EVALUATED`); state, version and events are untouched.
   * - Streak semantics for NRP < 0: if this cycle is exactly the month after the last evaluated
   *   one, the streak grows by 1; otherwise (first evaluation ever, or a gap of one or more
   *   unevaluated months) it restarts at 1, because the months are not consecutive.
   *   NRP >= 0 resets the streak to 0.
   * - A streak of 2 suspends overdraft privileges (L_max -> 0) once and emits
   *   OverdraftSuspendedEvent. Lifting a suspension requires staff compliance review, never a
   *   silent automatic unsuspension.
   * - No other event is raised: the cycle's figures are recorded as EL/NRP snapshot rows, and
   *   DR-4 / Rule 06 do not list a routine risk evaluation among audited actions.
   */
  evaluateBillingCycle(input: BillingCycleEvaluationInput): BillingCycleEvaluationOutcome {
    assertDistinctAccounts(input.accounts)

    const previousCycle = this.#lastEvaluatedCycle
    if (previousCycle !== null && !input.billingCycle.isAfter(previousCycle)) {
      return { status: 'ALREADY_EVALUATED', lastEvaluatedCycle: previousCycle }
    }

    const riskTier = this.#trustScore.tier
    const probabilityOfDefault = this.#trustScore.probabilityOfDefault
    const lossGivenDefault = this.#lossGivenDefault
    const accountMetrics = input.accounts.map((account) => ({
      accountId: account.accountId,
      metrics: RiskMetrics.calculate({
        riskTier,
        probabilityOfDefault,
        lossGivenDefault,
        balance: account.balance,
        pendingUnsettledDebits: account.pendingUnsettledDebits,
        grossProfit: account.grossProfit,
      }),
    }))
    const customerMetrics = RiskMetrics.forCustomer(
      riskTier,
      accountMetrics.map((account) => account.metrics),
      { probabilityOfDefault, lossGivenDefault },
    )

    let newlySuspended = false
    if (customerMetrics.isNegativeNrp()) {
      const continuesStreak =
        previousCycle !== null && input.billingCycle.isImmediatelyAfter(previousCycle)
      this.#consecutiveNegativeCycles = continuesStreak ? this.#consecutiveNegativeCycles + 1 : 1
      if (
        this.#consecutiveNegativeCycles >= NEGATIVE_NRP_SUSPENSION_CYCLES &&
        !this.#overdraftSuspended
      ) {
        this.#overdraftSuspended = true
        newlySuspended = true
        this.addDomainEvent(
          new OverdraftSuspendedEvent({
            eventId: input.idGenerator.nextId(),
            riskProfileId: this.#id,
            userId: this.#userId,
            billingCycle: input.billingCycle.value,
            consecutiveNegativeCycles: this.#consecutiveNegativeCycles,
            exposureAtDefault: customerMetrics.ead,
            expectedLoss: customerMetrics.expectedLoss,
            grossProfit: customerMetrics.grossProfit,
            netRiskAdjustedProfit: customerMetrics.netRiskAdjustedProfit,
            evaluatedAt: input.evaluatedAt,
          }),
        )
      }
    } else {
      this.#consecutiveNegativeCycles = 0
    }

    this.#lastEvaluatedCycle = input.billingCycle
    this.#version += 1
    this.#evaluatedAt = input.evaluatedAt
    this.#updatedAt = input.evaluatedAt

    return {
      status: 'EVALUATED',
      customerMetrics,
      accountMetrics,
      consecutiveNegativeCycles: this.#consecutiveNegativeCycles,
      overdraftSuspended: this.#overdraftSuspended,
      newlySuspended,
    }
  }

  /**
   * Recomputes the customer's Trust Score and Risk Tier from updated components (SR-2.1).
   */
  recalculateTrustScore(
    input: TrustScoreComponentsInput,
    evaluatedAt: Date,
    eventId: string,
  ): void {
    this.#trustScore = TrustScore.calculate(input)
    this.#version += 1
    this.#evaluatedAt = evaluatedAt
    this.#updatedAt = evaluatedAt

    this.addDomainEvent(
      new RiskEvaluatedEvent({
        eventId,
        riskProfileId: this.#id,
        userId: this.#userId,
        trustScore: this.#trustScore.score,
        riskTier: this.#trustScore.tier,
        probabilityOfDefault: this.#trustScore.probabilityOfDefault,
        evaluatedAt,
      }),
    )
  }
}
