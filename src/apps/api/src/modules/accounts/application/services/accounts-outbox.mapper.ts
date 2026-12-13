import { AccountCreatedEvent } from '@/modules/accounts/domain/events/account-created.event.js'
import { DepositCompletedEvent } from '@/modules/accounts/domain/events/deposit-completed.event.js'
import { InterestCreditedEvent } from '@/modules/accounts/domain/events/interest-credited.event.js'
import { WithdrawalCompletedEvent } from '@/modules/accounts/domain/events/withdrawal-completed.event.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const ACCOUNTS_OUTBOX_EVENT_TYPE = {
  ACCOUNT_CREATED: 'account.created',
  DEPOSIT_COMPLETED: 'account.deposit_completed',
  WITHDRAWAL_COMPLETED: 'account.withdrawal_completed',
  INTEREST_CREDITED: 'account.interest_credited',
  AML_FLAGGED: 'aml.flagged',
  FORBIDDEN_RESOURCE: 'auth.forbidden_resource',
  DEPOSIT_FAILED: 'account.deposit_failed',
  WITHDRAWAL_FAILED: 'account.withdrawal_failed',
} as const

export interface AccountsOutboxContext {
  readonly actorId: string | null
  readonly role: RoleValue | null
  readonly requestId: string
}

const ACCOUNT_RESOURCE = 'account'
const LEDGER_TX_RESOURCE = 'ledger_transaction'

function clampRequestId(requestId: string): string {
  return requestId.slice(0, 64)
}

function accountCreatedMessage(
  event: AccountCreatedEvent,
  ctx: AccountsOutboxContext,
): OutboxMessage {
  return {
    eventId: event.eventId,
    eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED,
    aggregateType: ACCOUNT_RESOURCE,
    aggregateId: event.accountId,
    audit: {
      actorId: ctx.actorId,
      role: ctx.role,
      accountId: event.accountId,
      action: ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED,
      resourceType: ACCOUNT_RESOURCE,
      resourceId: event.accountId,
      amount: event.openingDeposit?.toDb() ?? null,
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: clampRequestId(ctx.requestId),
      occurredAt: event.occurredAt.toISOString(),
    },
    data: {
      accountId: event.accountId,
      accountNumber: event.accountNumber,
      userId: event.userId,
      accountType: event.accountType,
      overdraftLimit: event.overdraftLimit.toDb(),
      minBalanceFloor: event.minBalanceFloor.toDb(),
      interestRate: event.interestRate,
      openingDeposit: event.openingDeposit?.toDb() ?? null,
    },
  }
}

function depositCompletedMessages(
  event: DepositCompletedEvent,
  ctx: AccountsOutboxContext,
  amlEventId?: string,
): OutboxMessage[] {
  const messages: OutboxMessage[] = [
    {
      eventId: event.eventId,
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
      aggregateType: LEDGER_TX_RESOURCE,
      aggregateId: event.transactionId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.accountId,
        action: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
        resourceType: LEDGER_TX_RESOURCE,
        resourceId: event.transactionId,
        amount: event.amount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        transactionId: event.transactionId,
        accountId: event.accountId,
        userId: event.userId,
        amount: event.amount.toDb(),
        balanceAfter: event.balanceAfter.toDb(),
        amlFlagged: event.amlFlagged,
      },
    },
  ]

  if (event.amlFlagged) {
    if (!amlEventId) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    messages.push({
      eventId: amlEventId,
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
      aggregateType: LEDGER_TX_RESOURCE,
      aggregateId: event.transactionId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.accountId,
        action: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
        resourceType: LEDGER_TX_RESOURCE,
        resourceId: event.transactionId,
        amount: event.amount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: 'AML_SINGLE_TX_THRESHOLD',
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        transactionId: event.transactionId,
        accountId: event.accountId,
        userId: event.userId,
        amount: event.amount.toDb(),
        threshold: '10000.0000',
        staffVerificationRequired: false,
      },
    })
  }

  return messages
}

function withdrawalCompletedMessages(
  event: WithdrawalCompletedEvent,
  ctx: AccountsOutboxContext,
  amlEventId?: string,
): OutboxMessage[] {
  const messages: OutboxMessage[] = [
    {
      eventId: event.eventId,
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
      aggregateType: LEDGER_TX_RESOURCE,
      aggregateId: event.transactionId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.accountId,
        action: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
        resourceType: LEDGER_TX_RESOURCE,
        resourceId: event.transactionId,
        amount: event.amount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        transactionId: event.transactionId,
        accountId: event.accountId,
        userId: event.userId,
        amount: event.amount.toDb(),
        balanceAfter: event.balanceAfter.toDb(),
        amlFlagged: event.amlFlagged,
      },
    },
  ]

  if (event.amlFlagged && amlEventId !== undefined) {
    messages.push({
      eventId: amlEventId,
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
      aggregateType: LEDGER_TX_RESOURCE,
      aggregateId: event.transactionId,
      audit: {
        actorId: ctx.actorId,
        role: ctx.role,
        accountId: event.accountId,
        action: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
        resourceType: LEDGER_TX_RESOURCE,
        resourceId: event.transactionId,
        amount: event.amount.toDb(),
        outcome: 'SUCCESS',
        reasonCode: 'AML_SINGLE_TX_THRESHOLD',
        requestId: clampRequestId(ctx.requestId),
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        transactionId: event.transactionId,
        accountId: event.accountId,
        userId: event.userId,
        amount: event.amount.toDb(),
        threshold: '10000.0000',
      },
    })
  }

  return messages
}

function interestCreditedMessage(
  event: InterestCreditedEvent,
  ctx: AccountsOutboxContext,
): OutboxMessage {
  return {
    eventId: event.eventId,
    eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.INTEREST_CREDITED,
    aggregateType: LEDGER_TX_RESOURCE,
    aggregateId: event.transactionId,
    audit: {
      actorId: ctx.actorId,
      role: ctx.role,
      accountId: event.accountId,
      action: ACCOUNTS_OUTBOX_EVENT_TYPE.INTEREST_CREDITED,
      resourceType: LEDGER_TX_RESOURCE,
      resourceId: event.transactionId,
      amount: event.interestAmount.toDb(),
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: clampRequestId(ctx.requestId),
      occurredAt: event.occurredAt.toISOString(),
    },
    data: {
      transactionId: event.transactionId,
      accountId: event.accountId,
      userId: event.userId,
      minDailyBalance: event.minDailyBalance.toDb(),
      interestAmount: event.interestAmount.toDb(),
      balanceAfter: event.balanceAfter.toDb(),
    },
  }
}

export function toAccountsOutboxMessages(
  events: readonly DomainEvent[],
  ctx: AccountsOutboxContext,
  nextEventId: () => string,
): OutboxMessage[] {
  const messages: OutboxMessage[] = []
  for (const event of events) {
    if (event instanceof AccountCreatedEvent) {
      messages.push(accountCreatedMessage(event, ctx))
    } else if (event instanceof DepositCompletedEvent) {
      const amlId = event.amlFlagged ? nextEventId() : undefined
      messages.push(...depositCompletedMessages(event, ctx, amlId))
    } else if (event instanceof WithdrawalCompletedEvent) {
      const amlId = event.amlFlagged ? nextEventId() : undefined
      messages.push(...withdrawalCompletedMessages(event, ctx, amlId))
    } else if (event instanceof InterestCreditedEvent) {
      messages.push(interestCreditedMessage(event, ctx))
    } else {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }
  return messages
}

export function toForbiddenResourceAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly accountId: string | null
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
    aggregateType: ACCOUNT_RESOURCE,
    aggregateId: input.accountId ?? input.actorId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: ACCOUNTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
      resourceType: ACCOUNT_RESOURCE,
      resourceId: input.accountId,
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

export function toDepositCeilingAmlAuditMessage(input: {
  readonly eventId: string
  readonly actorId: string
  readonly role: RoleValue
  readonly accountId: string | null
  readonly aggregateId?: string
  readonly amount: Money
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  const aggregateId = input.accountId ?? input.aggregateId ?? input.actorId
  return {
    eventId: input.eventId,
    eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
    aggregateType: input.accountId === null ? 'user' : ACCOUNT_RESOURCE,
    aggregateId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
      resourceType: input.accountId === null ? null : ACCOUNT_RESOURCE,
      resourceId: input.accountId,
      amount: input.amount.toDb(),
      outcome: 'FAILURE',
      reasonCode: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      ...(input.accountId === null && input.aggregateId !== undefined
        ? { userId: input.aggregateId }
        : {}),
      accountId: input.accountId,
      amount: input.amount.toDb(),
      ceiling: '50000.0000',
      staffVerificationRequired: true,
      reasonCode: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED,
    },
  }
}

export function toFinancialFailureAuditMessage(input: {
  readonly eventId: string
  readonly eventType:
    | typeof ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_FAILED
    | typeof ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED
  readonly actorId: string
  readonly role: RoleValue
  readonly accountId: string
  readonly amount: Money | null
  readonly reasonCode: ErrorCodeValue
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: input.eventType,
    aggregateType: ACCOUNT_RESOURCE,
    aggregateId: input.accountId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: input.eventType,
      resourceType: ACCOUNT_RESOURCE,
      resourceId: input.accountId,
      amount: input.amount?.toDb() ?? null,
      outcome: 'FAILURE',
      reasonCode: input.reasonCode,
      requestId: clampRequestId(input.requestId),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      accountId: input.accountId,
      amount: input.amount?.toDb() ?? null,
      reasonCode: input.reasonCode,
    },
  }
}
