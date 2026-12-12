import { describe, expect, it } from 'vitest'

import {
  ACCOUNTS_OUTBOX_EVENT_TYPE,
  toAccountsOutboxMessages,
  toDepositCeilingAmlAuditMessage,
  toFinancialFailureAuditMessage,
  toForbiddenResourceAuditMessage,
} from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { AccountCreatedEvent } from '@/modules/accounts/domain/events/account-created.event.js'
import { DepositCompletedEvent } from '@/modules/accounts/domain/events/deposit-completed.event.js'
import { InterestCreditedEvent } from '@/modules/accounts/domain/events/interest-credited.event.js'
import { WithdrawalCompletedEvent } from '@/modules/accounts/domain/events/withdrawal-completed.event.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const CTX = {
  actorId: '11111111-1111-4111-8111-111111111111',
  role: Role.CUSTOMER,
  requestId: 'req_test_accounts_001',
}

class UnknownTestEvent extends DomainEvent {}

describe('accounts outbox mapper', () => {
  it('emits both account.withdrawal_completed and aml.flagged when WithdrawalCompletedEvent has amlFlagged', () => {
    let seq = 0
    const messages = toAccountsOutboxMessages(
      [
        new WithdrawalCompletedEvent({
          eventId: 'ev-wd-aml',
          occurredAt: NOW,
          accountId: 'acc-1',
          userId: CTX.actorId,
          transactionId: 'tx-wd-aml',
          amount: Money.fromDb('10000.0000'),
          balanceAfter: Money.fromDb('5000.0000'),
          amlFlagged: true,
          referenceNote: null,
        }),
      ],
      CTX,
      () => `generated-${++seq}`,
    )

    expect(messages).toHaveLength(2)
    expect(messages.map((message) => message.eventType)).toEqual([
      ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
      ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
    ])
    expect(messages[1]).toMatchObject({
      eventId: 'generated-1',
      aggregateType: 'ledger_transaction',
      aggregateId: 'tx-wd-aml',
      audit: {
        accountId: 'acc-1',
        action: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
        outcome: 'SUCCESS',
        amount: '10000.0000',
        reasonCode: 'AML_SINGLE_TX_THRESHOLD',
      },
      data: {
        threshold: '10000.0000',
      },
    })
  })

  it('maps AccountCreated, DepositCompleted (with AML flag), WithdrawalCompleted, and InterestCredited', () => {
    let seq = 0
    const messages = toAccountsOutboxMessages(
      [
        new AccountCreatedEvent({
          eventId: 'ev-1',
          occurredAt: NOW,
          accountId: 'acc-1',
          accountNumber: 'SIGMA-000001',
          userId: CTX.actorId,
          accountType: AccountType.CURRENT,
          overdraftLimit: Money.fromDb('500.0000'),
          minBalanceFloor: Money.zero(),
          interestRate: '0.0000',
          openingDeposit: Money.fromDb('10000.0000'),
        }),
        new DepositCompletedEvent({
          eventId: 'ev-2',
          occurredAt: NOW,
          accountId: 'acc-1',
          userId: CTX.actorId,
          transactionId: 'tx-2',
          amount: Money.fromDb('10000.0000'),
          balanceAfter: Money.fromDb('10000.0000'),
          amlFlagged: true,
          referenceNote: null,
        }),
        new WithdrawalCompletedEvent({
          eventId: 'ev-3',
          occurredAt: NOW,
          accountId: 'acc-1',
          userId: CTX.actorId,
          transactionId: 'tx-3',
          amount: Money.fromDb('250.0000'),
          balanceAfter: Money.fromDb('9750.0000'),
          amlFlagged: false,
          referenceNote: 'ATM',
        }),
        new InterestCreditedEvent({
          eventId: 'ev-4',
          occurredAt: NOW,
          accountId: 'acc-2',
          userId: CTX.actorId,
          transactionId: 'tx-4',
          minDailyBalance: Money.fromDb('1000.0000'),
          interestAmount: Money.fromDb('2.0833'),
          balanceAfter: Money.fromDb('1002.0833'),
        }),
      ],
      CTX,
      () => `generated-${++seq}`,
    )

    expect(messages.map((m) => m.eventType)).toEqual([
      ACCOUNTS_OUTBOX_EVENT_TYPE.ACCOUNT_CREATED,
      ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
      ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
      ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
      ACCOUNTS_OUTBOX_EVENT_TYPE.INTEREST_CREDITED,
    ])
    expect(messages[2]?.eventId).toBe('generated-1')
    expect(messages[2]?.audit.action).toBe('aml.flagged')
    expect(messages[2]?.audit.amount).toBe('10000.0000')
  })

  it('throws ERR_INTERNAL on unmapped domain event', () => {
    expect(() =>
      toAccountsOutboxMessages(
        [new UnknownTestEvent({ eventId: 'ev-x', occurredAt: NOW })],
        CTX,
        () => 'x',
      ),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }))
  })

  it('builds forbidden resource, deposit ceiling AML, and failure audit messages', () => {
    const forbidden = toForbiddenResourceAuditMessage({
      eventId: 'ev-f',
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      accountId: 'acc-other',
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(forbidden.eventType).toBe('auth.forbidden_resource')
    expect(forbidden.audit.outcome).toBe('FAILURE')
    expect(forbidden.audit.reasonCode).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)

    const amlCeiling = toDepositCeilingAmlAuditMessage({
      eventId: 'ev-c',
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      accountId: 'acc-1',
      amount: Money.fromDb('50000.0100'),
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(amlCeiling.eventType).toBe('aml.flagged')
    expect(amlCeiling.audit.outcome).toBe('FAILURE')
    expect(amlCeiling.audit.reasonCode).toBe(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)

    const failure = toFinancialFailureAuditMessage({
      eventId: 'ev-w',
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      accountId: 'acc-1',
      amount: Money.fromDb('400.0000'),
      reasonCode: ErrorCode.ERR_INSUFFICIENT_FUNDS,
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(failure.audit.outcome).toBe('FAILURE')
    expect(failure.audit.reasonCode).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)
  })
})
