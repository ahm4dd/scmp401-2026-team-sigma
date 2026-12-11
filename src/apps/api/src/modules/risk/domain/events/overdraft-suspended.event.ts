import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface OverdraftSuspendedEventPayload {
  readonly riskProfileId: string
  readonly userId: string
  /** UTC calendar month (YYYY-MM) whose evaluation completed the negative-NRP streak. */
  readonly billingCycle: string
  readonly consecutiveNegativeCycles: number
  /** Per-customer NRP for `billingCycle` (SR-2.4). */
  readonly netRiskAdjustedProfit: Money
  readonly evaluatedAt: Date
}

/**
 * Emitted when a customer exhibits NRP < 0 for two consecutive billing cycles and automatic
 * overdraft suspension (L_max -> 0) activates (SR-2.4). The suspension applies to the customer,
 * i.e. to every Current Account the customer holds.
 */
export class OverdraftSuspendedEvent extends DomainEvent {
  readonly riskProfileId: string
  readonly userId: string
  readonly billingCycle: string
  readonly consecutiveNegativeCycles: number
  readonly netRiskAdjustedProfit: Money
  readonly evaluatedAt: Date

  constructor(payload: OverdraftSuspendedEventPayload) {
    super()
    this.riskProfileId = payload.riskProfileId
    this.userId = payload.userId
    this.billingCycle = payload.billingCycle
    this.consecutiveNegativeCycles = payload.consecutiveNegativeCycles
    this.netRiskAdjustedProfit = payload.netRiskAdjustedProfit
    this.evaluatedAt = payload.evaluatedAt
  }
}
