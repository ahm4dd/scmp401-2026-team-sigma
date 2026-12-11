import { LOSS_GIVEN_DEFAULT } from '@/modules/risk/domain/risk.constants.js'
import { probabilityOfDefaultForTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'

export interface RiskMetricsInput {
  readonly riskTier: RiskTierValue
  readonly balance: Money
  readonly pendingUnsettledDebits: Money
  readonly grossProfit: Money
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

    const utilizedOverdraft = input.balance.isNegative()
      ? Money.zero().minus(input.balance)
      : Money.zero()

    const rawEad = utilizedOverdraft.plus(input.pendingUnsettledDebits)
    const ead = rawEad.roundToStorage()
    const pd = probabilityOfDefaultForTier(input.riskTier)
    const lgd = LOSS_GIVEN_DEFAULT

    // Keep full 34-digit precision across PD * EAD * LGD; round once at output (ADR 0006).
    const expectedLoss = rawEad.times(pd).times(lgd).roundToStorage()
    const grossProfit = input.grossProfit.roundToStorage()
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
