import { describe, expect, it } from 'vitest'

import {
  TransferAggregate,
  type TransferAccountState,
} from '@/modules/transfers/domain/aggregates/transfer.aggregate.js'
import { TransferCompletedEvent } from '@/modules/transfers/domain/events/transfer-completed.event.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'
const SRC_ID = '550e8400-e29b-41d4-a716-446655440000'
const DST_ID = '660e8400-e29b-41d4-a716-446655440001'

function makeAccount(overrides?: Partial<TransferAccountState>): TransferAccountState {
  return {
    accountId: overrides?.accountId ?? SRC_ID,
    userId: overrides?.userId ?? USER_A,
    accountType: overrides?.accountType ?? AccountType.CURRENT,
    status: overrides?.status ?? 'ACTIVE',
    balance: overrides?.balance ?? Money.fromDb('6000.0000'),
    overdraftLimit: overrides?.overdraftLimit ?? Money.fromDb('500.0000'),
    minBalanceFloor: overrides?.minBalanceFloor ?? Money.zero(),
  }
}

describe('transfer aggregate (SR-3.4, SR-1.4, DR-1, DR-2)', () => {
  it('rejects self-transfers, non-positive amounts, and negative tracking inputs', () => {
    expect(() => TransferAggregate.assertNotSelfTransfer(SRC_ID, SRC_ID)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED }),
    )

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-0',
        eventId: 'ev-0',
        actorUserId: USER_A,
        source: makeAccount(),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.zero(),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_AMOUNT }))

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-neg',
        eventId: 'ev-neg',
        actorUserId: USER_A,
        source: makeAccount(),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('10.00'),
        sourcePendingHolds: Money.fromDb('-1.0000'),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrow(RangeError)
  })

  it('requires step-up MFA strictly above $2,500.00 and respects riskCurrentOverdraftLimit', () => {
    expect(TransferAggregate.requiresStepUpMfa(Money.fromDb('2500.00'))).toBe(false)
    expect(TransferAggregate.requiresStepUpMfa(Money.fromDb('2500.01'))).toBe(true)

    const atThreshold = TransferAggregate.execute({
      transferId: 'tr-1',
      eventId: 'ev-1',
      actorUserId: USER_A,
      source: makeAccount({ balance: Money.fromDb('3000.0000') }),
      destination: makeAccount({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
      amount: Money.fromDb('2500.00'),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
      inRecoveryCooldown: false,
      stepUpVerified: false,
      referenceNote: 'Threshold check',
      occurredAt: NOW,
    })

    expect(atThreshold.currency).toBe('USD')
    expect(atThreshold.amlFlagged).toBe(false)
    expect(atThreshold.referenceNote).toBe('Threshold check')
    expect(atThreshold.createdAt).toBe(NOW)
    expect(atThreshold.sourceBalanceAfter.toDb()).toBe('500.0000')
    expect(atThreshold.destinationBalanceAfter.toDb()).toBe('2600.0000')
    expect(atThreshold.getDomainEvents()[0]).toBeInstanceOf(TransferCompletedEvent)

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-2',
        eventId: 'ev-2',
        actorUserId: USER_A,
        source: makeAccount({ balance: Money.fromDb('3000.0000') }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('2500.01'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-risk',
        eventId: 'ev-risk',
        actorUserId: USER_A,
        source: makeAccount({
          balance: Money.fromDb('100.0000'),
          overdraftLimit: Money.fromDb('500.0000'),
        }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('100.01'),
        sourcePendingHolds: Money.zero(),
        riskCurrentOverdraftLimit: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
  })

  it('enforces exact $5,000.00 daily UTC transfer limit ($5,000.00 passes, $5,000.01 fails)', () => {
    const allowed = TransferAggregate.execute({
      transferId: 'tr-1',
      eventId: 'ev-1',
      actorUserId: USER_A,
      source: makeAccount({ balance: Money.fromDb('6000.0000') }),
      destination: makeAccount({ accountId: DST_ID, userId: USER_B, balance: Money.zero() }),
      amount: Money.fromDb('3000.00'),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.fromDb('2000.0000'),
      dailyOutboundTotalUtc: Money.fromDb('2000.0000'),
      inRecoveryCooldown: false,
      stepUpVerified: true,
      referenceNote: null,
      occurredAt: NOW,
    })
    expect(allowed.sourceBalanceAfter.toDb()).toBe('3000.0000')

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-2',
        eventId: 'ev-2',
        actorUserId: USER_A,
        source: makeAccount({ balance: Money.fromDb('6000.0000') }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('3000.01'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.fromDb('2000.0000'),
        dailyOutboundTotalUtc: Money.fromDb('2000.0000'),
        inRecoveryCooldown: false,
        stepUpVerified: true,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_DAILY_LIMIT_EXCEEDED }))
  })

  it('enforces 24h MFA recovery cooldown $200.00/day outbound cap ($200.00 passes, $200.01 fails)', () => {
    const allowed = TransferAggregate.execute({
      transferId: 'tr-1',
      eventId: 'ev-1',
      actorUserId: USER_A,
      source: makeAccount({ balance: Money.fromDb('1000.0000') }),
      destination: makeAccount({ accountId: DST_ID, userId: USER_B, balance: Money.zero() }),
      amount: Money.fromDb('50.00'),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.fromDb('150.0000'),
      dailyOutboundTotalUtc: Money.fromDb('150.0000'),
      inRecoveryCooldown: true,
      stepUpVerified: false,
      referenceNote: null,
      occurredAt: NOW,
    })
    expect(allowed.sourceBalanceAfter.toDb()).toBe('950.0000')

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-2',
        eventId: 'ev-2',
        actorUserId: USER_A,
        source: makeAccount({ balance: Money.fromDb('1000.0000') }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('50.01'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.fromDb('150.0000'),
        dailyOutboundTotalUtc: Money.fromDb('150.0000'),
        inRecoveryCooldown: true,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT }))
  })

  it('rejects missing/frozen/closed destination, non-owner source, inactive source, and savings floor breach', () => {
    for (const destination of [
      null,
      makeAccount({ accountId: DST_ID, userId: USER_B, status: 'FROZEN' }),
      makeAccount({ accountId: DST_ID, userId: USER_B, status: 'CLOSED' }),
    ]) {
      expect(() =>
        TransferAggregate.execute({
          transferId: 'tr-dest',
          eventId: 'ev-dest',
          actorUserId: USER_A,
          source: makeAccount(),
          destination,
          amount: Money.fromDb('50.00'),
          sourcePendingHolds: Money.zero(),
          dailyTransferTotalUtc: Money.zero(),
          dailyOutboundTotalUtc: Money.zero(),
          inRecoveryCooldown: false,
          stepUpVerified: false,
          referenceNote: null,
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT }))
    }

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-own',
        eventId: 'ev-own',
        actorUserId: USER_B,
        source: makeAccount(),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('50.00'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-frz',
        eventId: 'ev-frz',
        actorUserId: USER_A,
        source: makeAccount({ status: 'FROZEN' }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('50.00'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }))

    expect(() =>
      TransferAggregate.execute({
        transferId: 'tr-sav',
        eventId: 'ev-sav',
        actorUserId: USER_A,
        source: makeAccount({
          accountType: AccountType.SAVINGS,
          balance: Money.fromDb('150.0000'),
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.fromDb('100.0000'),
        }),
        destination: makeAccount({ accountId: DST_ID, userId: USER_B }),
        amount: Money.fromDb('50.01'),
        sourcePendingHolds: Money.zero(),
        dailyTransferTotalUtc: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        stepUpVerified: false,
        referenceNote: null,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
  })
})
