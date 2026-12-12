import { PaymentSettledEvent } from '@/modules/payments/domain/events/payment-settled.event.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const PAYMENTS_OUTBOX_EVENT_TYPE = {
  PAYMENT_COMPLETED: 'payment.completed',
  PAYMENT_FAILED: 'payment.failed',
  AML_FLAGGED: 'aml.flagged',
  FORBIDDEN_RESOURCE: 'auth.forbidden_resource',
} as const

export interface PaymentsOutboxContext {
  readonly actorId: string
  readonly role: RoleValue
  readonly requestId: string
}

const PAYMENT_HOLD_RESOURCE = 'payment_hold'
const ACCOUNT_RESOURCE = 'account'

function clampRequestId(requestId: string): string {
  return requestId.slice(0, 64)
}

export function toPaymentSettledOutboxMessages(
  events: readonly DomainEvent[],
  ctx: PaymentsOutboxContext,
  nextEventId: () => string,
): OutboxMessage[] {
  const settledEvents = events.filter(
    (event): event is PaymentSettledEvent => event instanceof PaymentSettledEvent,
  )
  if (settledEvents.length === 0) {
    throw new DomainError(ErrorCode.ERR_INTERNAL)
  }

  const messages: OutboxMessage[] = []
  for (const event of settledEvents) {
    messages.push({
      eventId: event.eventId,
      eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_COMPLETED,
      aggregateType: PAYMENT_HOLD_RESOURCE,
      aggregateId: event.paymentId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.fromAccountId,
        action: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_COMPLETED,
        resourceType: PAYMENT_HOLD_RESOURCE,
        resourceId: event.paymentId,
        amount: event.totalAmount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        paymentId: event.paymentId,
        transactionId: event.transactionId,
        fromAccountId: event.fromAccountId,
        merchantId: event.merchantId,
        amount: event.amount.toDb(),
        feeAmount: event.feeAmount.toDb(),
        totalAmount: event.totalAmount.toDb(),
        balanceAfter: event.balanceAfter.toDb(),
        gatewayReference: event.gatewayReference,
        amlFlagged: event.amlFlagged,
      },
    })

    if (event.amlFlagged) {
      messages.push({
        eventId: nextEventId(),
        eventType: PAYMENTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
        aggregateType: PAYMENT_HOLD_RESOURCE,
        aggregateId: event.paymentId,
        audit: {
          actorId: ctx.actorId,
          role: ctx.role,
          accountId: event.fromAccountId,
          action: PAYMENTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
          resourceType: PAYMENT_HOLD_RESOURCE,
          resourceId: event.paymentId,
          amount: event.totalAmount.toDb(),
          outcome: 'SUCCESS',
          reasonCode: 'AML_SINGLE_TX_THRESHOLD',
          requestId: clampRequestId(ctx.requestId),
          occurredAt: event.occurredAt.toISOString(),
        },
        data: {
          paymentId: event.paymentId,
          transactionId: event.transactionId,
          fromAccountId: event.fromAccountId,
          merchantId: event.merchantId,
          amount: event.totalAmount.toDb(),
          threshold: '10000.0000',
        },
      })
    }
  }

  return messages
}

export function toPaymentFailureAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly paymentId: string | null
  readonly fromAccountId: string | null
  readonly merchantId: string
  readonly amount: Money | null
  readonly reasonCode: ErrorCodeValue
  readonly requestId: string
  readonly occurredAt: Date
  readonly gatewayReference?: string | null
}): OutboxMessage {
  let aggregateType: string = PAYMENT_HOLD_RESOURCE
  let aggregateId: string = input.eventId
  let resourceType: string | null = null
  let resourceId: string | null = null

  if (input.paymentId !== null) {
    aggregateType = PAYMENT_HOLD_RESOURCE
    aggregateId = input.paymentId
    resourceType = PAYMENT_HOLD_RESOURCE
    resourceId = input.paymentId
  } else if (input.fromAccountId !== null) {
    aggregateType = ACCOUNT_RESOURCE
    aggregateId = input.fromAccountId
    resourceType = ACCOUNT_RESOURCE
    resourceId = input.fromAccountId
  }

  return {
    eventId: input.eventId,
    eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_FAILED,
    aggregateType,
    aggregateId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.fromAccountId,
      action: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_FAILED,
      resourceType,
      resourceId,
      amount: input.amount ? input.amount.toDb() : null,
      outcome: 'FAILURE',
      reasonCode: input.reasonCode,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      paymentId: input.paymentId,
      fromAccountId: input.fromAccountId,
      merchantId: input.merchantId,
      amount: input.amount ? input.amount.toDb() : null,
      gatewayReference: input.gatewayReference ?? null,
    },
  }
}

export function toPaymentForbiddenAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly accountId: string | null
  readonly resourceType: 'account' | 'payment_hold'
  readonly resourceId: string
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: PAYMENTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
    aggregateType: input.resourceType === 'account' ? ACCOUNT_RESOURCE : PAYMENT_HOLD_RESOURCE,
    aggregateId: input.resourceId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: PAYMENTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      amount: null,
      outcome: 'FAILURE',
      reasonCode: ErrorCode.ERR_FORBIDDEN_RESOURCE,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      resourceType: input.resourceType,
      resourceId: input.resourceId,
    },
  }
}
