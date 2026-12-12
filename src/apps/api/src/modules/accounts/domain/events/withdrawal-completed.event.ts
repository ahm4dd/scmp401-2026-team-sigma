import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface WithdrawalCompletedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly accountId: string
  readonly userId: string
  readonly transactionId: string
  readonly amount: Money
  readonly balanceAfter: Money
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
}

export class WithdrawalCompletedEvent extends DomainEvent {
  readonly accountId: string
  readonly userId: string
  readonly transactionId: string
  readonly amount: Money
  readonly balanceAfter: Money
  readonly amlFlagged: boolean
  readonly referenceNote: string | null

  constructor(payload: WithdrawalCompletedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.accountId = payload.accountId
    this.userId = payload.userId
    this.transactionId = payload.transactionId
    this.amount = payload.amount
    this.balanceAfter = payload.balanceAfter
    this.amlFlagged = payload.amlFlagged
    this.referenceNote = payload.referenceNote
  }
}
