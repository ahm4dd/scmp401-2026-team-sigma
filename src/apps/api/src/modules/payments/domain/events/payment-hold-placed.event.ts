import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface PaymentHoldPlacedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly invoiceReference: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly amlFlagged: boolean
}

export class PaymentHoldPlacedEvent extends DomainEvent {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly invoiceReference: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly amlFlagged: boolean

  constructor(payload: PaymentHoldPlacedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.paymentId = payload.paymentId
    this.transactionId = payload.transactionId
    this.fromAccountId = payload.fromAccountId
    this.merchantId = payload.merchantId
    this.invoiceReference = payload.invoiceReference
    this.amount = payload.amount
    this.feeAmount = payload.feeAmount
    this.totalAmount = payload.totalAmount
    this.amlFlagged = payload.amlFlagged
  }
}
