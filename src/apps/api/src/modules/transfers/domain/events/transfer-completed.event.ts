import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface TransferCompletedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly transferId: string
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly actorUserId: string
  readonly amount: Money
  readonly sourceBalanceAfter: Money
  readonly destinationBalanceAfter: Money
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
}

export class TransferCompletedEvent extends DomainEvent {
  readonly transferId: string
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly actorUserId: string
  readonly amount: Money
  readonly sourceBalanceAfter: Money
  readonly destinationBalanceAfter: Money
  readonly amlFlagged: boolean
  readonly referenceNote: string | null

  constructor(payload: TransferCompletedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.transferId = payload.transferId
    this.fromAccountId = payload.fromAccountId
    this.toAccountId = payload.toAccountId
    this.actorUserId = payload.actorUserId
    this.amount = payload.amount
    this.sourceBalanceAfter = payload.sourceBalanceAfter
    this.destinationBalanceAfter = payload.destinationBalanceAfter
    this.amlFlagged = payload.amlFlagged
    this.referenceNote = payload.referenceNote
  }
}
