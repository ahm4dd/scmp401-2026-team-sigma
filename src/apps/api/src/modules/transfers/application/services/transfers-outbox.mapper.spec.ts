import { describe, expect, it } from 'vitest'

import {
  TRANSFERS_OUTBOX_EVENT_TYPE,
  toTransferFailureAuditMessage,
  toTransferForbiddenAuditMessage,
  toTransfersOutboxMessages,
} from '@/modules/transfers/application/services/transfers-outbox.mapper.js'
import { TransferCompletedEvent } from '@/modules/transfers/domain/events/transfer-completed.event.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const CTX = {
  actorId: '11111111-1111-4111-8111-111111111111',
  role: Role.CUSTOMER,
  requestId: 'req_transfer_outbox_01',
}

class UnknownTransferEvent extends DomainEvent {}

describe('transfers outbox mapper', () => {
  it('maps TransferCompletedEvent and appends aml.flagged when >= $10,000', () => {
    const messages = toTransfersOutboxMessages(
      [
        new TransferCompletedEvent({
          eventId: 'ev-tr-1',
          occurredAt: NOW,
          transferId: 'tr-1',
          fromAccountId: 'acc-1',
          toAccountId: 'acc-2',
          actorUserId: CTX.actorId,
          amount: Money.fromDb('10000.0000'),
          sourceBalanceAfter: Money.fromDb('5000.0000'),
          destinationBalanceAfter: Money.fromDb('11000.0000'),
          amlFlagged: true,
          referenceNote: null,
        }),
      ],
      CTX,
      () => 'ev-aml-1',
    )

    expect(messages.map((m) => m.eventType)).toEqual([
      TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_COMPLETED,
      TRANSFERS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
    ])
    expect(messages[1]?.eventId).toBe('ev-aml-1')
  })

  it('throws ERR_INTERNAL for unknown events and formats failure/forbidden audit messages', () => {
    expect(() =>
      toTransfersOutboxMessages(
        [new UnknownTransferEvent({ eventId: 'ev-u', occurredAt: NOW })],
        CTX,
        () => 'x',
      ),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }))

    const forbidden = toTransferForbiddenAuditMessage({
      eventId: 'ev-f',
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      accountId: 'acc-1',
      resourceId: 'tr-1',
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(forbidden.audit.action).toBe('auth.forbidden_resource')
    expect(forbidden.audit.outcome).toBe('FAILURE')

    const failure = toTransferFailureAuditMessage({
      eventId: 'ev-fail',
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      fromAccountId: 'acc-1',
      toAccountId: 'acc-2',
      amount: Money.fromDb('100.0000'),
      reasonCode: ErrorCode.ERR_INSUFFICIENT_FUNDS,
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(failure.eventType).toBe('transfer.failed')
    expect(failure.audit.reasonCode).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)

    const failureByNumber = toTransferFailureAuditMessage({
      eventId: 'ev-fail-num',
      actorId: CTX.actorId,
      role: Role.CUSTOMER,
      fromAccountId: 'acc-1',
      toAccountId: null,
      toAccountNumber: 'SIGMA-999999',
      amount: Money.fromDb('100.0000'),
      reasonCode: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT,
      requestId: CTX.requestId,
      occurredAt: NOW,
    })
    expect(failureByNumber.data).toMatchObject({
      toAccountId: null,
      toAccountNumber: 'SIGMA-999999',
    })
  })
})
