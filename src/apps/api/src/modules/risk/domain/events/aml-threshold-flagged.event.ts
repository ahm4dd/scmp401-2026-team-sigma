import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface AmlThresholdFlaggedEventPayload {
  readonly userId: string
  readonly accountId?: string
  readonly transactionId?: string
  readonly amount: Money
  readonly threshold: Money
}

/**
 * Emitted when a single financial transaction meets or exceeds the $10,000.00
 * Anti-Money Laundering regulatory reporting threshold (DR-3).
 */
export class AmlThresholdFlaggedEvent extends DomainEvent {
  readonly userId: string
  readonly accountId?: string
  readonly transactionId?: string
  readonly amount: Money
  readonly threshold: Money

  constructor(payload: AmlThresholdFlaggedEventPayload) {
    super()
    this.userId = payload.userId
    this.accountId = payload.accountId
    this.transactionId = payload.transactionId
    this.amount = payload.amount
    this.threshold = payload.threshold
  }
}
