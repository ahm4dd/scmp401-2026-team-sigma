import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface PaymentFailedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly totalAmount: Money
  readonly reasonCode: string
  readonly gatewayReference: string | null
}

export class PaymentFailedEvent extends DomainEvent {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly totalAmount: Money
  readonly reasonCode: string
  readonly gatewayReference: string | null

  constructor(payload: PaymentFailedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.paymentId = payload.paymentId
    this.transactionId = payload.transactionId
    this.fromAccountId = payload.fromAccountId
    this.merchantId = payload.merchantId
    this.totalAmount = payload.totalAmount
    this.reasonCode = payload.reasonCode
    this.gatewayReference = payload.gatewayReference
  }
}
