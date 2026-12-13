import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface OverdraftSuspendedEventPayload {
  readonly eventId: string
  readonly occurredAt?: Date
  readonly riskProfileId: string
  readonly userId: string
  /** UTC calendar month (YYYY-MM) whose evaluation completed the negative-NRP streak. */
  readonly billingCycle: string
  readonly consecutiveNegativeCycles: number
  /** Per-customer figures for `billingCycle` (SR-2.4). */
  readonly exposureAtDefault: Money
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
  readonly evaluatedAt: Date
}

/**
 * Emitted when a customer exhibits NRP < 0 for two consecutive billing cycles and automatic
 * overdraft suspension (L_max -> 0) activates (SR-2.4). The suspension applies to the customer,
 * i.e. to every Current Account the customer holds.
 *
 * Published to the outbox as `risk.overdraft_suspended` in the same transaction as the profile
 * change (ADR 0005). Consumer contract for `accounts` (#35): see the ADR 0005 amendment.
 */
export class OverdraftSuspendedEvent extends DomainEvent {
  readonly riskProfileId: string
  readonly userId: string
  readonly billingCycle: string
  readonly consecutiveNegativeCycles: number
  readonly exposureAtDefault: Money
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
  readonly evaluatedAt: Date

  constructor(payload: OverdraftSuspendedEventPayload) {
    super({
      eventId: payload.eventId,
      occurredAt: payload.occurredAt ?? payload.evaluatedAt,
    })
    this.riskProfileId = payload.riskProfileId
    this.userId = payload.userId
    this.billingCycle = payload.billingCycle
    this.consecutiveNegativeCycles = payload.consecutiveNegativeCycles
    this.exposureAtDefault = payload.exposureAtDefault
    this.expectedLoss = payload.expectedLoss
    this.grossProfit = payload.grossProfit
    this.netRiskAdjustedProfit = payload.netRiskAdjustedProfit
    this.evaluatedAt = payload.evaluatedAt
  }
}
