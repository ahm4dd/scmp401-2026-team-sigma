import { describe, expect, it, vi } from 'vitest'

import { AccountPaymentAdapter } from '@/modules/accounts/application/services/account-payment.adapter.js'
import { AccountStatus, GlAccountCode } from '@/modules/accounts/domain/accounts.constants.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { MerchantRepositoryPort } from '@/modules/accounts/application/ports/merchant.repository.port.js'
import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const TX = Object.freeze({}) as TransactionContext
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const MERCHANT_ID = '66666666-6666-4666-8666-666666666666'
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333'
const TX_ID = '44444444-4444-4444-8444-444444444444'
const IDEMP_KEY = '55555555-5555-4555-8555-555555555555'

function createAdapter(
  overrides: {
    readonly accountRepository?: Partial<AccountRepositoryPort>
    readonly ledgerRepository?: Partial<LedgerRepositoryPort>
    readonly merchantRepository?: Partial<MerchantRepositoryPort>
    readonly idempotencyStore?: Partial<IdempotencyStorePort>
    readonly riskEvaluationPort?: Partial<RiskEvaluationPort>
    readonly outboxWriter?: Partial<OutboxWriterPort>
  } = {},
) {
  const unitOfWork: AccountsUnitOfWorkPort = {
    run: vi.fn(async (work) => work(TX)),
  }
  const accountRepository = {
    updateBalanceAndVersion: vi.fn().mockResolvedValue(undefined),
    upsertDailyBalance: vi.fn().mockResolvedValue(undefined),
    findAccountIdsByUserId: vi.fn().mockResolvedValue([ACCOUNT_ID]),
    findByIdsForUpdate: vi.fn().mockResolvedValue(new Map()),
    ...overrides.accountRepository,
  } as unknown as AccountRepositoryPort

  const ledgerRepository = {
    acquirePaymentIdempotencyLock: vi.fn().mockResolvedValue(undefined),
    hasPendingPaymentWithIdempotencyKey: vi.fn().mockResolvedValue(false),
    getPendingHoldTotal: vi.fn().mockResolvedValue(Money.fromDb('10.0000')),
    getDailyOutboundTotalForUserUtc: vi.fn().mockResolvedValue(Money.fromDb('25.0000')),
    createPendingPaymentHold: vi.fn().mockResolvedValue(undefined),
    activateSettlingPaymentHoldExemption: vi.fn().mockResolvedValue(undefined),
    finalizeSettledPaymentHold: vi.fn().mockResolvedValue(undefined),
    releaseFailedPaymentHold: vi.fn().mockResolvedValue(undefined),
    findPaymentById: vi.fn().mockResolvedValue(null),
    ...overrides.ledgerRepository,
  } as unknown as LedgerRepositoryPort

  const merchantRepository = {
    findById: vi.fn().mockResolvedValue(null),
    findPaginated: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    ...overrides.merchantRepository,
  } as unknown as MerchantRepositoryPort

  const idempotencyStore = {
    findActiveRecordOutsideTx: vi.fn().mockResolvedValue({ found: false }),
    findActiveRecord: vi.fn().mockResolvedValue({ found: false }),
    deleteExpiredRecord: vi.fn().mockResolvedValue(undefined),
    saveRecord: vi.fn().mockResolvedValue(undefined),
    ...overrides.idempotencyStore,
  } as unknown as IdempotencyStorePort

  const riskEvaluationPort = {
    getRiskProfileByUserId: vi.fn().mockResolvedValue(null),
    ...overrides.riskEvaluationPort,
  } as unknown as RiskEvaluationPort

  const outboxWriter = {
    append: vi.fn().mockResolvedValue(undefined),
    ...overrides.outboxWriter,
  } as unknown as OutboxWriterPort

  return {
    adapter: new AccountPaymentAdapter(
      unitOfWork,
      accountRepository,
      ledgerRepository,
      merchantRepository,
      idempotencyStore,
      riskEvaluationPort,
      outboxWriter,
    ),
    unitOfWork,
    accountRepository,
    ledgerRepository,
    merchantRepository,
    idempotencyStore,
    riskEvaluationPort,
    outboxWriter,
  }
}

describe('account payment adapter (ADR 0004, ADR 0007, ADR 0012)', () => {
  it('delegates executeInTransaction and findIdempotencyOutsideTx cleanly', async () => {
    const now = new Date('2026-12-12T10:00:00.000Z')
    const { adapter, unitOfWork } = createAdapter({
      idempotencyStore: {
        findActiveRecordOutsideTx: vi.fn().mockResolvedValue({
          found: true,
          expired: false,
          requestHash: 'hash',
          responseStatus: 201,
          responseBody: { paymentId: PAYMENT_ID },
        }),
      },
    })

    const txResult = await adapter.executeInTransaction(async (tx) => {
      expect(tx).toBe(TX)
      return 'done'
    })
    expect(txResult).toBe('done')
    expect(unitOfWork.run).toHaveBeenCalledTimes(1)

    const replay = await adapter.findIdempotencyOutsideTx(
      {
        userId: USER_ID,
        method: 'POST',
        path: '/api/v1/payments',
        idempotencyKey: IDEMP_KEY,
        requestHash: 'hash',
      },
      now,
    )
    expect(replay).toEqual({
      replayed: true,
      responseStatus: 201,
      responseBody: { paymentId: PAYMENT_ID },
    })
  })

  it('acquires user+key advisory lock and returns existing in-tx idempotency replay before checking in-flight holds', async () => {
    const { adapter, ledgerRepository } = createAdapter({
      idempotencyStore: {
        findActiveRecord: vi.fn().mockResolvedValue({
          found: true,
          expired: false,
          requestHash: 'hash',
          responseStatus: 201,
          responseBody: { paymentId: PAYMENT_ID },
        }),
      },
    })

    const replay = await adapter.checkIdempotencyAndInFlightInTx(
      TX,
      {
        userId: USER_ID,
        method: 'POST',
        path: '/api/v1/payments',
        idempotencyKey: IDEMP_KEY,
        requestHash: 'hash',
      },
      new Date('2026-12-12T10:00:00.000Z'),
    )
    expect(replay).toEqual({
      replayed: true,
      responseStatus: 201,
      responseBody: { paymentId: PAYMENT_ID },
    })
    expect(ledgerRepository.acquirePaymentIdempotencyLock).toHaveBeenCalledWith(
      TX,
      USER_ID,
      IDEMP_KEY,
    )
    expect(ledgerRepository.hasPendingPaymentWithIdempotencyKey).not.toHaveBeenCalled()
  })

  it('throws 409 ERR_CONCURRENT_TX_CONFLICT when an in-flight PENDING_SETTLEMENT payment holds the same user idempotency key', async () => {
    const { adapter, ledgerRepository } = createAdapter({
      ledgerRepository: {
        hasPendingPaymentWithIdempotencyKey: vi.fn().mockResolvedValue(true),
      },
    })

    await expect(
      adapter.checkIdempotencyAndInFlightInTx(
        TX,
        {
          userId: USER_ID,
          method: 'POST',
          path: '/api/v1/payments',
          idempotencyKey: IDEMP_KEY,
          requestHash: 'hash',
        },
        new Date('2026-12-12T10:00:00.000Z'),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }))
    expect(ledgerRepository.hasPendingPaymentWithIdempotencyKey).toHaveBeenCalledWith(
      TX,
      USER_ID,
      IDEMP_KEY,
    )

    const okAdapter = createAdapter()
    await expect(
      okAdapter.adapter.checkIdempotencyAndInFlightInTx(
        TX,
        {
          userId: USER_ID,
          method: 'POST',
          path: '/api/v1/payments',
          idempotencyKey: IDEMP_KEY,
          requestHash: 'hash',
        },
        new Date('2026-12-12T10:00:00.000Z'),
      ),
    ).resolves.toBeNull()
  })

  it('reads getEffectiveOverdraftLimit and locks source accounts with and without cooldown owner IDs', async () => {
    const account = AccountAggregate.reconstitute({
      id: ACCOUNT_ID,
      accountNumber: '1000000001',
      userId: USER_ID,
      accountType: AccountType.CURRENT,
      status: AccountStatus.ACTIVE,
      currency: 'USD',
      balance: Money.fromDb('500.0000'),
      overdraftLimit: Money.fromDb('100.0000'),
      minBalanceFloor: Money.zero(),
      interestRate: '0.0000',
      freezeReasonCode: null,
      version: 2,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    })
    const { adapter, accountRepository } = createAdapter({
      riskEvaluationPort: {
        getRiskProfileByUserId: vi.fn().mockResolvedValue({
          currentOverdraftLimit: Money.fromDb('50.0000'),
        }),
      },
      accountRepository: {
        findAccountIdsByUserId: vi.fn().mockResolvedValue(['99999999-9999-4999-8999-999999999999']),
        findByIdsForUpdate: vi
          .fn()
          .mockResolvedValueOnce(new Map([[ACCOUNT_ID, account]]))
          .mockResolvedValueOnce(new Map()),
      },
    })

    await expect(adapter.getEffectiveOverdraftLimit(USER_ID)).resolves.toEqual(
      Money.fromDb('50.0000'),
    )

    const snapshot = await adapter.lockSourceAccountForPayment(TX, ACCOUNT_ID, USER_ID)
    expect(snapshot).toMatchObject({ accountId: ACCOUNT_ID, userId: USER_ID, version: 2 })
    expect(accountRepository.findAccountIdsByUserId).toHaveBeenCalledWith(USER_ID, TX)

    const missing = await adapter.lockSourceAccountForPayment(TX, ACCOUNT_ID)
    expect(missing).toBeNull()
  })

  it('reads merchant, capacity inputs (with/without daily outbound), hold creation, release, list, lookup, and standalone audit', async () => {
    const { adapter, ledgerRepository, merchantRepository, outboxWriter, unitOfWork } =
      createAdapter()

    await adapter.findMerchantById(TX, MERCHANT_ID)
    expect(merchantRepository.findById).toHaveBeenCalledWith(MERCHANT_ID, TX)

    const dayStart = new Date('2026-12-12T00:00:00.000Z')
    const dayEnd = new Date('2026-12-13T00:00:00.000Z')
    const withCooldown = await adapter.getPaymentCapacityInputsInTx(
      TX,
      ACCOUNT_ID,
      USER_ID,
      dayStart,
      dayEnd,
      true,
    )
    expect(withCooldown.existingPendingHolds.toDb()).toBe('10.0000')
    expect(withCooldown.dailyOutboundTotalUtc.toDb()).toBe('25.0000')

    const noCooldown = await adapter.getPaymentCapacityInputsInTx(
      TX,
      ACCOUNT_ID,
      USER_ID,
      dayStart,
      dayEnd,
      false,
    )
    expect(noCooldown.dailyOutboundTotalUtc.toDb()).toBe('0.0000')

    await adapter.createPendingPaymentHold(TX, {
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      sourceAccountId: ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      invoiceReference: 'INV-1',
      amount: Money.fromDb('20.0000'),
      feeAmount: Money.zero(),
      amlFlagged: false,
      idempotencyKey: IDEMP_KEY,
      createdAt: dayStart,
    })
    expect(ledgerRepository.createPendingPaymentHold).toHaveBeenCalledTimes(1)

    await adapter.releaseFailedPaymentHold(TX, {
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      gatewayReference: null,
    })
    expect(ledgerRepository.releaseFailedPaymentHold).toHaveBeenCalledTimes(1)

    await adapter.listMerchants({ page: 1, pageSize: 20, activeOnly: true })
    expect(merchantRepository.findPaginated).toHaveBeenCalledTimes(1)

    await adapter.findPaymentById(PAYMENT_ID)
    expect(ledgerRepository.findPaymentById).toHaveBeenCalledWith(PAYMENT_ID)

    // Empty standalone audit is a no-op
    await adapter.recordStandaloneAudit([])
    expect(unitOfWork.run).not.toHaveBeenCalled()

    // Non-empty opens a transaction and appends
    await adapter.recordStandaloneAudit([{ eventId: PAYMENT_ID } as unknown as OutboxMessage])
    expect(unitOfWork.run).toHaveBeenCalledTimes(1)
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)
  })

  it('activates forced-post GUC BEFORE balance update and omits FEE_INCOME leg when fee is 0.0000', async () => {
    const callOrder: string[] = []
    const { adapter, ledgerRepository } = createAdapter({
      accountRepository: {
        updateBalanceAndVersion: vi.fn(async () => {
          callOrder.push('updateBalanceAndVersion')
        }),
      },
      ledgerRepository: {
        activateSettlingPaymentHoldExemption: vi.fn(async () => {
          callOrder.push('activateExemption')
        }),
        finalizeSettledPaymentHold: vi.fn(async () => {
          callOrder.push('finalizeHold')
        }),
      },
    })

    const settledAt = new Date('2026-12-12T10:00:00.000Z')
    await adapter.applySettledPayment(TX, {
      sourceAccount: {
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        accountType: 'CURRENT',
        status: 'ACTIVE',
        balance: Money.fromDb('500.0000'),
        overdraftLimit: Money.fromDb('100.0000'),
        minBalanceFloor: Money.zero(),
        version: 1,
      },
      newSourceBalance: Money.fromDb('400.0000'),
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      amount: Money.fromDb('100.0000'),
      feeAmount: Money.zero(),
      totalAmount: Money.fromDb('100.0000'),
      gatewayReference: 'gw_001',
      settledAt,
      idempotency: {
        context: {
          userId: USER_ID,
          method: 'POST',
          path: '/api/v1/payments',
          idempotencyKey: IDEMP_KEY,
          requestHash: 'hash',
        },
        responseStatus: 201,
        responseBody: { paymentId: PAYMENT_ID },
        expiresAt: new Date('2026-12-13T10:00:00.000Z'),
      },
    })

    expect(callOrder).toEqual(['activateExemption', 'updateBalanceAndVersion', 'finalizeHold'])
    expect(ledgerRepository.finalizeSettledPaymentHold).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        legs: [
          expect.objectContaining({
            kind: 'CUSTOMER',
            side: 'DEBIT',
            amount: Money.fromDb('100.0000'),
          }),
          expect.objectContaining({
            kind: 'GL',
            glCode: GlAccountCode.MERCHANT_SETTLEMENT,
            side: 'CREDIT',
            amount: Money.fromDb('100.0000'),
          }),
        ],
      }),
    )
  })

  it('posts FEE_INCOME credit leg when feeAmount > 0', async () => {
    const { adapter, ledgerRepository } = createAdapter()
    const settledAt = new Date('2026-12-12T10:00:00.000Z')

    await adapter.applySettledPayment(TX, {
      sourceAccount: {
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        accountType: 'CURRENT',
        status: 'ACTIVE',
        balance: Money.fromDb('500.0000'),
        overdraftLimit: Money.zero(),
        minBalanceFloor: Money.zero(),
        version: 1,
      },
      newSourceBalance: Money.fromDb('398.5000'),
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      amount: Money.fromDb('100.0000'),
      feeAmount: Money.fromDb('1.5000'),
      totalAmount: Money.fromDb('101.5000'),
      gatewayReference: 'gw_002',
      settledAt,
      idempotency: {
        context: {
          userId: USER_ID,
          method: 'POST',
          path: '/api/v1/payments',
          idempotencyKey: IDEMP_KEY,
          requestHash: 'hash',
        },
        responseStatus: 201,
        responseBody: { paymentId: PAYMENT_ID },
        expiresAt: new Date('2026-12-13T10:00:00.000Z'),
      },
    })

    expect(ledgerRepository.finalizeSettledPaymentHold).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        legs: expect.arrayContaining([
          expect.objectContaining({
            kind: 'GL',
            glCode: GlAccountCode.FEE_INCOME,
            side: 'CREDIT',
            amount: Money.fromDb('1.5000'),
          }),
        ]),
      }),
    )
  })
})
