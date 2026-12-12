import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface PaymentSettledEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly balanceAfter: Money
  readonly gatewayReference: string
  readonly amlFlagged: boolean
}

export class PaymentSettledEvent extends DomainEvent {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly balanceAfter: Money
  readonly gatewayReference: string
  readonly amlFlagged: boolean

  constructor(payload: PaymentSettledEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.paymentId = payload.paymentId
    this.transactionId = payload.transactionId
    this.fromAccountId = payload.fromAccountId
    this.merchantId = payload.merchantId
    this.amount = payload.amount
    this.feeAmount = payload.feeAmount
    this.totalAmount = payload.totalAmount
    this.balanceAfter = payload.balanceAfter
    this.gatewayReference = payload.gatewayReference
    this.amlFlagged = payload.amlFlagged
  }
}
