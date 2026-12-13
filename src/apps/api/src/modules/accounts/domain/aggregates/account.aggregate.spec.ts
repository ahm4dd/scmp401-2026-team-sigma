import { describe, expect, it } from 'vitest'

import { AccountStatus } from '@/modules/accounts/domain/accounts.constants.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { AccountCreatedEvent } from '@/modules/accounts/domain/events/account-created.event.js'
import { DepositCompletedEvent } from '@/modules/accounts/domain/events/deposit-completed.event.js'
import { InterestCreditedEvent } from '@/modules/accounts/domain/events/interest-credited.event.js'
import { WithdrawalCompletedEvent } from '@/modules/accounts/domain/events/withdrawal-completed.event.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const USER_ID = '11111111-1111-4111-8111-111111111111'

function makeCurrentAccount(overrides?: {
  balance?: string
  overdraftLimit?: string
  status?: (typeof AccountStatus)[keyof typeof AccountStatus]
  version?: number
}): AccountAggregate {
  return AccountAggregate.reconstitute({
    id: ACCOUNT_ID,
    accountNumber: 'SIGMA-000001',
    userId: USER_ID,
    accountType: AccountType.CURRENT,
    status: overrides?.status ?? AccountStatus.ACTIVE,
    currency: 'USD',
    balance: Money.fromDb(overrides?.balance ?? '200.0000'),
    overdraftLimit: Money.fromDb(overrides?.overdraftLimit ?? '500.0000'),
    minBalanceFloor: Money.zero(),
    interestRate: '0.0000',
    freezeReasonCode: null,
    version: overrides?.version ?? 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
}

function makeSavingsAccount(overrides?: {
  balance?: string
  status?: (typeof AccountStatus)[keyof typeof AccountStatus]
}): AccountAggregate {
  return AccountAggregate.reconstitute({
    id: ACCOUNT_ID,
    accountNumber: 'SIGMA-000002',
    userId: USER_ID,
    accountType: AccountType.SAVINGS,
    status: overrides?.status ?? AccountStatus.ACTIVE,
    currency: 'USD',
    balance: Money.fromDb(overrides?.balance ?? '500.0000'),
    overdraftLimit: Money.zero(),
    minBalanceFloor: Money.fromDb('100.0000'),
    interestRate: '0.0250',
    freezeReasonCode: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
}

describe('account aggregate (SR-2.2, SR-2.3, SR-3.1, SR-3.2, DR-1, DR-3)', () => {
  describe('opening and reconstitution invariants', () => {
    it('opens a CURRENT account with tiered overdraft and optional opening deposit', () => {
      const account = AccountAggregate.open({
        id: ACCOUNT_ID,
        accountNumber: 'SIGMA-000001',
        userId: USER_ID,
        accountType: AccountType.CURRENT,
        overdraftLimit: Money.fromDb('500.0000'),
        openingDeposit: Money.fromDb('10000.00'),
        openingTransactionId: '770e8400-e29b-41d4-a716-446655440001',
        accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
        openingDepositEventId: '880e8400-e29b-41d4-a716-446655440002',
        occurredAt: NOW,
      })

      expect(account.id).toBe(ACCOUNT_ID)
      expect(account.accountNumber).toBe('SIGMA-000001')
      expect(account.userId).toBe(USER_ID)
      expect(account.status).toBe(AccountStatus.ACTIVE)
      expect(account.currency).toBe('USD')
      expect(account.freezeReasonCode).toBeNull()
      expect(account.createdAt).toBe(NOW)
      expect(account.updatedAt).toBe(NOW)
      expect(account.balance.toDb()).toBe('10000.0000')
      expect(account.overdraftLimit.toDb()).toBe('500.0000')
      expect(account.minBalanceFloor.toDb()).toBe('0.0000')
      expect(account.interestRate).toBe('0.0000')
      expect(account.version).toBe(1)

      const events = account.getDomainEvents()
      expect(events).toHaveLength(2)
      expect(events[0]).toBeInstanceOf(AccountCreatedEvent)
      expect(events[1]).toBeInstanceOf(DepositCompletedEvent)
      expect((events[1] as DepositCompletedEvent).amlFlagged).toBe(true)
    })

    it('opens a CURRENT account with zero balance when openingDeposit is omitted and validates invalid openingDeposit', () => {
      const account = AccountAggregate.open({
        id: ACCOUNT_ID,
        accountNumber: 'SIGMA-000001',
        userId: USER_ID,
        accountType: AccountType.CURRENT,
        overdraftLimit: Money.fromDb('200.0000'),
        accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
        occurredAt: NOW,
      })

      expect(account.balance.toDb()).toBe('0.0000')
      expect(account.overdraftLimit.toDb()).toBe('200.0000')
      expect(account.getDomainEvents()).toHaveLength(1)

      expect(() =>
        AccountAggregate.open({
          id: ACCOUNT_ID,
          accountNumber: 'SIGMA-000001',
          userId: USER_ID,
          accountType: AccountType.CURRENT,
          overdraftLimit: Money.zero(),
          openingDeposit: Money.zero(),
          accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT }))

      expect(() =>
        AccountAggregate.open({
          id: ACCOUNT_ID,
          accountNumber: 'SIGMA-000001',
          userId: USER_ID,
          accountType: AccountType.CURRENT,
          overdraftLimit: Money.zero(),
          openingDeposit: Money.fromDb('10.00'),
          accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
          occurredAt: NOW,
        }),
      ).toThrow(RangeError)
    })

    it('opens a SAVINGS account at exactly $100.00 and rejects $99.99 or missing deposit', () => {
      const savings = AccountAggregate.open({
        id: ACCOUNT_ID,
        accountNumber: 'SIGMA-000002',
        userId: USER_ID,
        accountType: AccountType.SAVINGS,
        overdraftLimit: Money.zero(),
        openingDeposit: Money.fromDb('100.00'),
        openingTransactionId: '770e8400-e29b-41d4-a716-446655440001',
        accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
        openingDepositEventId: '880e8400-e29b-41d4-a716-446655440002',
        occurredAt: NOW,
      })

      expect(savings.balance.toDb()).toBe('100.0000')
      expect(savings.minBalanceFloor.toDb()).toBe('100.0000')
      expect(savings.overdraftLimit.toDb()).toBe('0.0000')
      expect(savings.interestRate).toBe('0.0250')

      expect(() =>
        AccountAggregate.open({
          id: ACCOUNT_ID,
          accountNumber: 'SIGMA-000002',
          userId: USER_ID,
          accountType: AccountType.SAVINGS,
          overdraftLimit: Money.zero(),
          openingDeposit: Money.fromDb('99.99'),
          openingTransactionId: '770e8400-e29b-41d4-a716-446655440001',
          accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
          openingDepositEventId: '880e8400-e29b-41d4-a716-446655440002',
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

      expect(() =>
        AccountAggregate.open({
          id: ACCOUNT_ID,
          accountNumber: 'SIGMA-000002',
          userId: USER_ID,
          accountType: AccountType.SAVINGS,
          overdraftLimit: Money.zero(),
          accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))
    })

    it('rejects openingDeposit > $50,000.00 with ERR_DEPOSIT_CEILING_EXCEEDED and flags exact $50,000.00 for AML', () => {
      expect(() =>
        AccountAggregate.open({
          id: ACCOUNT_ID,
          accountNumber: 'SIGMA-000003',
          userId: USER_ID,
          accountType: AccountType.CURRENT,
          overdraftLimit: Money.fromDb('500.0000'),
          openingDeposit: Money.fromDb('50000.0100'),
          openingTransactionId: '770e8400-e29b-41d4-a716-446655440001',
          accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440001',
          openingDepositEventId: '880e8400-e29b-41d4-a716-446655440002',
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED }))

      const account = AccountAggregate.open({
        id: ACCOUNT_ID,
        accountNumber: 'SIGMA-000004',
        userId: USER_ID,
        accountType: AccountType.CURRENT,
        overdraftLimit: Money.fromDb('500.0000'),
        openingDeposit: Money.fromDb('50000.0000'),
        openingTransactionId: '770e8400-e29b-41d4-a716-446655440003',
        accountCreatedEventId: '880e8400-e29b-41d4-a716-446655440004',
        openingDepositEventId: '880e8400-e29b-41d4-a716-446655440005',
        occurredAt: NOW,
      })

      expect(account.balance.toDb()).toBe('50000.0000')
      const events = account.getDomainEvents()
      expect(events[1]).toBeInstanceOf(DepositCompletedEvent)
      expect((events[1] as DepositCompletedEvent).amlFlagged).toBe(true)
    })

    it('rejects malformed aggregate reconstitution props', () => {
      const valid = {
        id: ACCOUNT_ID,
        accountNumber: 'SIGMA-1',
        userId: USER_ID,
        accountType: AccountType.CURRENT,
        status: AccountStatus.ACTIVE,
        currency: 'USD',
        balance: Money.zero(),
        overdraftLimit: Money.zero(),
        minBalanceFloor: Money.zero(),
        interestRate: '0.0000',
        freezeReasonCode: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      }

      expect(() => AccountAggregate.reconstitute({ ...valid, id: ' ' })).toThrow(RangeError)
      expect(() => AccountAggregate.reconstitute({ ...valid, currency: 'EUR' })).toThrow(RangeError)
      expect(() =>
        AccountAggregate.reconstitute({ ...valid, overdraftLimit: Money.fromDb('-1.0000') }),
      ).toThrow(RangeError)
      expect(() => AccountAggregate.reconstitute({ ...valid, version: 0 })).toThrow(RangeError)
      expect(() =>
        AccountAggregate.reconstitute({
          ...valid,
          accountType: AccountType.SAVINGS,
          overdraftLimit: Money.fromDb('10.0000'),
          minBalanceFloor: Money.fromDb('100.0000'),
        }),
      ).toThrow(RangeError)
      expect(() =>
        AccountAggregate.reconstitute({
          ...valid,
          accountType: AccountType.SAVINGS,
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.fromDb('99.0000'),
        }),
      ).toThrow(RangeError)
    })
  })

  describe('deposits (SR-3.2, DR-3)', () => {
    it('flags AML at $10,000.00, does not flag $9,999.99, and rejects non-positive deposit', () => {
      const below = makeCurrentAccount({ balance: '0.0000' })
      const belowOutcome = below.deposit({
        amount: Money.fromDb('9999.99'),
        transactionId: 'tx-1',
        eventId: 'ev-1',
        occurredAt: NOW,
        referenceNote: null,
      })
      expect(belowOutcome.amlFlagged).toBe(false)
      expect(belowOutcome.balanceAfter.toDb()).toBe('9999.9900')
      expect(below.version).toBe(2)

      const atThreshold = makeCurrentAccount({ balance: '0.0000' })
      const atOutcome = atThreshold.deposit({
        amount: Money.fromDb('10000.00'),
        transactionId: 'tx-2',
        eventId: 'ev-2',
        occurredAt: NOW,
        referenceNote: 'Large payroll',
      })
      expect(atOutcome.amlFlagged).toBe(true)
      expect(atOutcome.balanceAfter.toDb()).toBe('10000.0000')

      expect(() =>
        atThreshold.deposit({
          amount: Money.zero(),
          transactionId: 'tx-3',
          eventId: 'ev-3',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT }))
    })

    it('accepts exactly $50,000.00 and rejects $50,000.01 with ERR_DEPOSIT_CEILING_EXCEEDED', () => {
      const allowed = makeCurrentAccount({ balance: '0.0000' })
      const outcome = allowed.deposit({
        amount: Money.fromDb('50000.00'),
        transactionId: 'tx-1',
        eventId: 'ev-1',
        occurredAt: NOW,
        referenceNote: null,
      })
      expect(outcome.amlFlagged).toBe(true)
      expect(outcome.balanceAfter.toDb()).toBe('50000.0000')

      const blocked = makeCurrentAccount({ balance: '0.0000' })
      expect(() =>
        blocked.deposit({
          amount: Money.fromDb('50000.01'),
          transactionId: 'tx-2',
          eventId: 'ev-2',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED }))
    })

    it('rejects deposit on FROZEN or CLOSED accounts with ERR_ACCOUNT_STATE_INVALID', () => {
      for (const status of [AccountStatus.FROZEN, AccountStatus.CLOSED]) {
        const account = makeCurrentAccount({ status })
        expect(() =>
          account.deposit({
            amount: Money.fromDb('50.00'),
            transactionId: 'tx-1',
            eventId: 'ev-1',
            occurredAt: NOW,
            referenceNote: null,
          }),
        ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }))
      }
    })
  })

  describe('withdrawals (SR-2.2, SR-2.3, SR-3.1)', () => {
    it('enforces exact $500.00 overdraft boundary and validates positive withdrawal amount', () => {
      const atLimit = makeCurrentAccount({ balance: '0.0000', overdraftLimit: '500.0000' })
      const outcome = atLimit.withdraw({
        amount: Money.fromDb('500.00'),
        dailyWithdrawnSoFar: Money.zero(),
        pendingHolds: Money.zero(),
        transactionId: 'tx-1',
        eventId: 'ev-1',
        occurredAt: NOW,
        referenceNote: null,
      })
      expect(outcome.balanceAfter.toDb()).toBe('-500.0000')
      expect(atLimit.getDomainEvents()[0]).toBeInstanceOf(WithdrawalCompletedEvent)

      const overLimit = makeCurrentAccount({ balance: '0.0000', overdraftLimit: '500.0000' })
      expect(() =>
        overLimit.withdraw({
          amount: Money.fromDb('500.01'),
          dailyWithdrawnSoFar: Money.zero(),
          pendingHolds: Money.zero(),
          transactionId: 'tx-2',
          eventId: 'ev-2',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))

      expect(() =>
        overLimit.withdraw({
          amount: Money.zero(),
          dailyWithdrawnSoFar: Money.zero(),
          pendingHolds: Money.zero(),
          transactionId: 'tx-3',
          eventId: 'ev-3',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_AMOUNT }))
    })

    it('enforces min(account.overdraftLimit, riskCurrentOverdraftLimit) per ADR 0005', () => {
      const account = makeCurrentAccount({ balance: '100.0000', overdraftLimit: '500.0000' })
      expect(account.effectiveOverdraftLimit(Money.fromDb('200.0000')).toDb()).toBe('200.0000')
      expect(() => account.effectiveOverdraftLimit(Money.fromDb('-1.0000'))).toThrow(RangeError)

      expect(() =>
        account.withdraw({
          amount: Money.fromDb('100.01'),
          dailyWithdrawnSoFar: Money.zero(),
          pendingHolds: Money.zero(),
          riskCurrentOverdraftLimit: Money.zero(),
          transactionId: 'tx-1',
          eventId: 'ev-1',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
    })

    it('enforces exact $100.00 floor on SAVINGS accounts ($100.00 left passes, $99.99 fails)', () => {
      const allowed = makeSavingsAccount({ balance: '500.0000' })
      const outcome = allowed.withdraw({
        amount: Money.fromDb('400.00'),
        dailyWithdrawnSoFar: Money.zero(),
        pendingHolds: Money.zero(),
        transactionId: 'tx-1',
        eventId: 'ev-1',
        occurredAt: NOW,
        referenceNote: null,
      })
      expect(outcome.balanceAfter.toDb()).toBe('100.0000')

      const blocked = makeSavingsAccount({ balance: '500.0000' })
      expect(() =>
        blocked.withdraw({
          amount: Money.fromDb('400.01'),
          dailyWithdrawnSoFar: Money.zero(),
          pendingHolds: Money.zero(),
          transactionId: 'tx-2',
          eventId: 'ev-2',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
    })

    it('enforces exact $2,000.00 daily UTC withdrawal limit ($2,000.00 passes, $2,000.01 fails)', () => {
      const allowed = makeCurrentAccount({ balance: '3000.0000' })
      const outcome = allowed.withdraw({
        amount: Money.fromDb('500.00'),
        dailyWithdrawnSoFar: Money.fromDb('1500.0000'),
        pendingHolds: Money.zero(),
        transactionId: 'tx-1',
        eventId: 'ev-1',
        occurredAt: NOW,
        referenceNote: null,
      })
      expect(outcome.balanceAfter.toDb()).toBe('2500.0000')

      const blocked = makeCurrentAccount({ balance: '3000.0000' })
      expect(() =>
        blocked.withdraw({
          amount: Money.fromDb('500.01'),
          dailyWithdrawnSoFar: Money.fromDb('1500.0000'),
          pendingHolds: Money.zero(),
          transactionId: 'tx-2',
          eventId: 'ev-2',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_DAILY_LIMIT_EXCEEDED }))
    })

    it('accounts for pending holds when checking available debit capacity', () => {
      const account = makeCurrentAccount({ balance: '100.0000', overdraftLimit: '200.0000' })
      expect(account.availableBalance(Money.fromDb('150.0000')).toDb()).toBe('150.0000')

      expect(() =>
        account.withdraw({
          amount: Money.fromDb('150.01'),
          dailyWithdrawnSoFar: Money.zero(),
          pendingHolds: Money.fromDb('150.0000'),
          transactionId: 'tx-1',
          eventId: 'ev-1',
          occurredAt: NOW,
          referenceNote: null,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
    })
  })

  describe('available balance, debit/credit, interest, and overdraft suspension', () => {
    it('clamps SAVINGS availableBalance at 0.0000 and returns 0 effective overdraft for SAVINGS', () => {
      const savings = makeSavingsAccount({ balance: '150.0000' })
      expect(savings.effectiveOverdraftLimit(Money.fromDb('500.0000')).toDb()).toBe('0.0000')
      expect(savings.availableBalance(Money.fromDb('100.0000')).toDb()).toBe('0.0000')
      expect(savings.availableBalance(Money.fromDb('10.0000')).toDb()).toBe('40.0000')
    })

    it('debits and credits for transfers and rejects invalid amounts or inactive targets', () => {
      const source = makeCurrentAccount({ balance: '500.0000' })
      const destFrozen = makeCurrentAccount({ balance: '100.0000', status: AccountStatus.FROZEN })

      expect(
        source
          .debit({
            amount: Money.fromDb('250.00'),
            pendingHolds: Money.zero(),
            occurredAt: NOW,
          })
          .toDb(),
      ).toBe('250.0000')

      expect(
        source
          .credit({
            amount: Money.fromDb('50.00'),
            occurredAt: NOW,
          })
          .toDb(),
      ).toBe('300.0000')

      expect(() =>
        source.debit({
          amount: Money.zero(),
          pendingHolds: Money.zero(),
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_AMOUNT }))

      expect(() =>
        source.credit({
          amount: Money.zero(),
          occurredAt: NOW,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_AMOUNT }))

      expect(() =>
        destFrozen.credit({
          amount: Money.fromDb('250.00'),
          occurredAt: NOW,
          inactiveErrorCode: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT }))
    })

    it('credits monthly SAVINGS interest, skips zero interest, and rejects CURRENT accounts', () => {
      const savings = makeSavingsAccount({ balance: '1000.0000' })
      const interest = savings.creditMonthlyInterest({
        minDailyBalance: Money.fromDb('1000.0000'),
        transactionId: 'tx-int-1',
        eventId: 'ev-int-1',
        occurredAt: NOW,
      })

      expect(interest.toDb()).toBe('2.0833')
      expect(savings.balance.toDb()).toBe('1002.0833')
      expect(savings.version).toBe(2)
      expect(savings.getDomainEvents()[0]).toBeInstanceOf(InterestCreditedEvent)

      const zeroInterest = savings.creditMonthlyInterest({
        minDailyBalance: Money.zero(),
        transactionId: 'tx-int-0',
        eventId: 'ev-int-0',
        occurredAt: NOW,
      })
      expect(zeroInterest.toDb()).toBe('0.0000')
      expect(savings.version).toBe(2)

      const current = makeCurrentAccount()
      expect(() =>
        current.creditMonthlyInterest({
          minDailyBalance: Money.fromDb('1000.0000'),
          transactionId: 'tx-int-cur',
          eventId: 'ev-int-cur',
          occurredAt: NOW,
        }),
      ).toThrow(RangeError)
    })

    it('suspends overdraft on CURRENT account and is idempotent when already zero or SAVINGS', () => {
      const current = makeCurrentAccount({ balance: '-300.0000', overdraftLimit: '500.0000' })
      expect(current.suspendOverdraft(NOW)).toBe(true)
      expect(current.overdraftLimit.toDb()).toBe('0.0000')
      expect(current.version).toBe(2)
      expect(current.suspendOverdraft(NOW)).toBe(false)

      const savings = makeSavingsAccount()
      expect(savings.suspendOverdraft(NOW)).toBe(false)
    })

    it('freezes an ACTIVE account and unfreezes a FROZEN account with monotonic version bump (SR-4.4)', () => {
      const account = makeCurrentAccount()
      account.freeze('FRAUD_SUSPECTED', NOW)

      expect(account.status).toBe(AccountStatus.FROZEN)
      expect(account.freezeReasonCode).toBe('FRAUD_SUSPECTED')
      expect(account.version).toBe(2)

      expect(() => account.freeze('AGAIN', NOW)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )

      const unfreezeAt = new Date(NOW.getTime() + 60_000)
      account.unfreeze(unfreezeAt)

      expect(account.status).toBe(AccountStatus.ACTIVE)
      expect(account.freezeReasonCode).toBeNull()
      expect(account.version).toBe(3)

      expect(() => account.unfreeze(unfreezeAt)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )

      const closed = makeCurrentAccount({ status: AccountStatus.CLOSED })
      expect(() => closed.freeze('FRAUD_SUSPECTED', NOW)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )
      expect(() => closed.unfreeze(NOW)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )
    })
  })
})
