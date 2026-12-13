import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface InterestCreditedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly accountId: string
  readonly userId: string
  readonly transactionId: string
  readonly minDailyBalance: Money
  readonly interestAmount: Money
  readonly balanceAfter: Money
}

export class InterestCreditedEvent extends DomainEvent {
  readonly accountId: string
  readonly userId: string
  readonly transactionId: string
  readonly minDailyBalance: Money
  readonly interestAmount: Money
  readonly balanceAfter: Money

  constructor(payload: InterestCreditedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.accountId = payload.accountId
    this.userId = payload.userId
    this.transactionId = payload.transactionId
    this.minDailyBalance = payload.minDailyBalance
    this.interestAmount = payload.interestAmount
    this.balanceAfter = payload.balanceAfter
  }
}
