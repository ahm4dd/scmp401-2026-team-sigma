import { LOSS_GIVEN_DEFAULT } from '@/modules/risk/domain/risk.constants.js'
import { probabilityOfDefaultForTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'

const UNIT_DECIMAL_PATTERN = /^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/u

function assertUnitDecimalRate(value: string, label: string): void {
  if (!UNIT_DECIMAL_PATTERN.test(value)) {
    throw new RangeError(
      `${label} must be a decimal string between 0 and 1 with up to 4 decimal places.`,
    )
  }
}

export interface RiskExposureInput {
  readonly probabilityOfDefault: string
  readonly exposureAtDefault: Money
  readonly grossProfit: Money
  readonly lossGivenDefault?: string
}

/** The two additive per-account figures that roll up into a customer's EL/NRP (SR-2.4). */
export interface AccountExposureFigures {
  readonly ead: Money
  readonly grossProfit: Money
}

export interface RiskMetricsInput {
  readonly riskTier: RiskTierValue
  readonly probabilityOfDefault?: string
  readonly lossGivenDefault?: string
  readonly balance: Money
  readonly pendingUnsettledDebits: Money
  readonly grossProfit: Money
}

export interface CustomerRiskMetricsOverrides {
  readonly probabilityOfDefault?: string
  readonly lossGivenDefault?: string
}

/**
 * Immutable Expected Loss (EL) and Net Risk-Adjusted Profit (NRP) value object (SR-2.4, DR-1).
 *
 * Formulas (all executed strictly via Money / decimal.js 34-digit precision, ROUND_HALF_EVEN):
 *   EAD = |min(0, balance)| + pendingUnsettledDebits
 *   EL  = PD(T) * EAD * LGD
 *   NRP = GP - EL
 */
export class RiskMetrics {
  readonly #ead: Money
  readonly #pd: string
  readonly #lgd: string
  readonly #expectedLoss: Money
  readonly #grossProfit: Money
  readonly #netRiskAdjustedProfit: Money

  private constructor(
    ead: Money,
    pd: string,
    lgd: string,
    expectedLoss: Money,
    grossProfit: Money,
    netRiskAdjustedProfit: Money,
  ) {
    this.#ead = ead
    this.#pd = pd
    this.#lgd = lgd
    this.#expectedLoss = expectedLoss
    this.#grossProfit = grossProfit
    this.#netRiskAdjustedProfit = netRiskAdjustedProfit
  }

  static calculate(input: RiskMetricsInput): RiskMetrics {
    if (input.pendingUnsettledDebits.isNegative()) {
      throw new RangeError('pendingUnsettledDebits must be non-negative.')
    }

    const utilizedOverdraft = Money.min(Money.zero(), input.balance).abs()

    const rawEad = utilizedOverdraft.plus(input.pendingUnsettledDebits)
    return RiskMetrics.#compute(
      input.probabilityOfDefault ?? probabilityOfDefaultForTier(input.riskTier),
      rawEad,
      input.grossProfit,
      input.lossGivenDefault ?? LOSS_GIVEN_DEFAULT,
    )
  }

  /**
   * Builds EL/NRP from an already-known EAD (e.g. stored per-account snapshot rows).
   */
  static fromExposure(input: RiskExposureInput): RiskMetrics {
    if (input.exposureAtDefault.isNegative()) {
      throw new RangeError('exposureAtDefault must be non-negative.')
    }
    return RiskMetrics.#compute(
      input.probabilityOfDefault,
      input.exposureAtDefault,
      input.grossProfit,
      input.lossGivenDefault ?? LOSS_GIVEN_DEFAULT,
    )
  }

  /**
   * Per-customer EL/NRP (SR-2.4): EAD and GP are summed across the customer's accounts, then EL
   * is rounded once on the total. Each account's EAD is its own utilized overdraft plus pending
   * debits, so a positive balance on one account never nets off an overdraft on another.
   */
  static forCustomer(
    riskTier: RiskTierValue,
    accounts: readonly AccountExposureFigures[],
    overrides?: CustomerRiskMetricsOverrides,
  ): RiskMetrics {
    let exposureAtDefault = Money.zero()
    let grossProfit = Money.zero()
    for (const account of accounts) {
      exposureAtDefault = exposureAtDefault.plus(account.ead)
      grossProfit = grossProfit.plus(account.grossProfit)
    }
    return RiskMetrics.fromExposure({
      probabilityOfDefault:
        overrides?.probabilityOfDefault ?? probabilityOfDefaultForTier(riskTier),
      lossGivenDefault: overrides?.lossGivenDefault,
      exposureAtDefault,
      grossProfit,
    })
  }

  static #compute(
    pd: string,
    rawEad: Money,
    rawGrossProfit: Money,
    lgd = LOSS_GIVEN_DEFAULT,
  ): RiskMetrics {
    assertUnitDecimalRate(pd, 'probabilityOfDefault')
    assertUnitDecimalRate(lgd, 'lossGivenDefault')

    const ead = rawEad.roundToStorage()

    // Keep full 34-digit precision across PD * EAD * LGD; round once at output (ADR 0006).
    const expectedLoss = rawEad.times(pd).times(lgd).roundToStorage()
    const grossProfit = rawGrossProfit.roundToStorage()
    const netRiskAdjustedProfit = grossProfit.minus(expectedLoss).roundToStorage()

    return new RiskMetrics(ead, pd, lgd, expectedLoss, grossProfit, netRiskAdjustedProfit)
  }

  get ead(): Money {
    return this.#ead
  }

  get pd(): string {
    return this.#pd
  }

  get lgd(): string {
    return this.#lgd
  }

  get expectedLoss(): Money {
    return this.#expectedLoss
  }

  get grossProfit(): Money {
    return this.#grossProfit
  }

  get netRiskAdjustedProfit(): Money {
    return this.#netRiskAdjustedProfit
  }

  isNegativeNrp(): boolean {
    return this.#netRiskAdjustedProfit.isNegative()
  }
}
