import { TransferCompletedEvent } from '@/modules/transfers/domain/events/transfer-completed.event.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const TRANSFERS_OUTBOX_EVENT_TYPE = {
  TRANSFER_COMPLETED: 'transfer.completed',
  TRANSFER_FAILED: 'transfer.failed',
  AML_FLAGGED: 'aml.flagged',
  FORBIDDEN_RESOURCE: 'auth.forbidden_resource',
} as const

export interface TransfersOutboxContext {
  readonly actorId: string
  readonly role: RoleValue
  readonly requestId: string
}

const LEDGER_TX_RESOURCE = 'ledger_transaction'
const ACCOUNT_RESOURCE = 'account'

function clampRequestId(requestId: string): string {
  return requestId.slice(0, 64)
}

export function toTransfersOutboxMessages(
  events: readonly DomainEvent[],
  ctx: TransfersOutboxContext,
  nextEventId: () => string,
): OutboxMessage[] {
  const messages: OutboxMessage[] = []
  for (const event of events) {
    if (!(event instanceof TransferCompletedEvent)) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }

    messages.push({
      eventId: event.eventId,
      eventType: TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_COMPLETED,
      aggregateType: LEDGER_TX_RESOURCE,
      aggregateId: event.transferId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.fromAccountId,
        action: TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_COMPLETED,
        resourceType: LEDGER_TX_RESOURCE,
        resourceId: event.transferId,
        amount: event.amount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        transferId: event.transferId,
        fromAccountId: event.fromAccountId,
        toAccountId: event.toAccountId,
        amount: event.amount.toDb(),
        sourceBalanceAfter: event.sourceBalanceAfter.toDb(),
        destinationBalanceAfter: event.destinationBalanceAfter.toDb(),
        amlFlagged: event.amlFlagged,
      },
    })

    if (event.amlFlagged) {
      messages.push({
        eventId: nextEventId(),
        eventType: TRANSFERS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
        aggregateType: LEDGER_TX_RESOURCE,
        aggregateId: event.transferId,
        audit: {
          actorId: ctx.actorId,
          role: ctx.role,
          accountId: event.fromAccountId,
          action: TRANSFERS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
          resourceType: LEDGER_TX_RESOURCE,
          resourceId: event.transferId,
          amount: event.amount.toDb(),
          outcome: 'SUCCESS',
          reasonCode: 'AML_SINGLE_TX_THRESHOLD',
          requestId: clampRequestId(ctx.requestId),
          occurredAt: event.occurredAt.toISOString(),
        },
        data: {
          transferId: event.transferId,
          fromAccountId: event.fromAccountId,
          toAccountId: event.toAccountId,
          amount: event.amount.toDb(),
          threshold: '10000.0000',
        },
      })
    }
  }
  return messages
}

export function toTransferForbiddenAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly accountId: string | null
  readonly resourceId: string | null
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: TRANSFERS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
    aggregateType: ACCOUNT_RESOURCE,
    aggregateId: input.accountId ?? input.resourceId ?? input.actorId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: TRANSFERS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
      resourceType: ACCOUNT_RESOURCE,
      resourceId: input.resourceId,
      amount: null,
      outcome: 'FAILURE',
      reasonCode: ErrorCode.ERR_FORBIDDEN_RESOURCE,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      actorId: input.actorId,
      accountId: input.accountId,
      reasonCode: ErrorCode.ERR_FORBIDDEN_RESOURCE,
    },
  }
}

export function toTransferFailureAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly fromAccountId: string
  readonly toAccountId: string | null
  readonly toAccountNumber?: string | null
  readonly amount: Money
  readonly reasonCode: ErrorCodeValue
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_FAILED,
    aggregateType: ACCOUNT_RESOURCE,
    aggregateId: input.fromAccountId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.fromAccountId,
      action: TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_FAILED,
      resourceType: ACCOUNT_RESOURCE,
      resourceId: input.fromAccountId,
      amount: input.amount.toDb(),
      outcome: 'FAILURE',
      reasonCode: input.reasonCode,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      ...(input.toAccountNumber !== undefined && input.toAccountNumber !== null
        ? { toAccountNumber: input.toAccountNumber }
        : {}),
      amount: input.amount.toDb(),
      reasonCode: input.reasonCode,
    },
  }
}
