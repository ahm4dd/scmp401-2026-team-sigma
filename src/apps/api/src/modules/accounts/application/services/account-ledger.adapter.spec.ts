import { createMock } from '@golevelup/ts-vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AccountLedgerAdapter } from '@/modules/accounts/application/services/account-ledger.adapter.js'
import { AccountStatus } from '@/modules/accounts/domain/accounts.constants.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const NOW = new Date('2026-12-10T12:00:00.000Z')
const SRC_ID = '550e8400-e29b-41d4-a716-446655440000'
const DST_ID = '660e8400-e29b-41d4-a716-446655440001'
const USER_ID = '11111111-1111-4111-8111-111111111111'

function makeAccount(id: string, balance: string): AccountAggregate {
  return AccountAggregate.reconstitute({
    id,
    accountNumber: `SIGMA-${id.slice(0, 8)}`,
    userId: USER_ID,
    accountType: AccountType.CURRENT,
    status: AccountStatus.ACTIVE,
    currency: 'USD',
    balance: Money.fromDb(balance),
    overdraftLimit: Money.fromDb('500.0000'),
    minBalanceFloor: Money.zero(),
    interestRate: '0.0000',
    freezeReasonCode: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
}

describe('account ledger adapter', () => {
  let unitOfWork: DeepMocked<AccountsUnitOfWorkPort>
  let accountRepository: DeepMocked<AccountRepositoryPort>
  let ledgerRepository: DeepMocked<LedgerRepositoryPort>
  let idempotencyStore: DeepMocked<IdempotencyStorePort>
  let riskEvaluationPort: DeepMocked<RiskEvaluationPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let adapter: AccountLedgerAdapter

  beforeEach(() => {
    unitOfWork = createMock<AccountsUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))
    accountRepository = createMock<AccountRepositoryPort>()
    ledgerRepository = createMock<LedgerRepositoryPort>()
    idempotencyStore = createMock<IdempotencyStorePort>()
    riskEvaluationPort = createMock<RiskEvaluationPort>()
    outboxWriter = createMock<OutboxWriterPort>()

    adapter = new AccountLedgerAdapter(
      unitOfWork,
      accountRepository,
      ledgerRepository,
      idempotencyStore,
      riskEvaluationPort,
      outboxWriter,
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('executes transaction work and delegates read queries to repositories and risk port', async () => {
    ledgerRepository.getPendingHoldTotal.mockResolvedValue(Money.fromDb('50.0000'))
    ledgerRepository.getDailyTransferTotalUtc.mockResolvedValue(Money.fromDb('100.0000'))
    ledgerRepository.getDailyOutboundTotalForUserUtc.mockResolvedValue(Money.fromDb('150.0000'))
    ledgerRepository.findTransferById.mockResolvedValue(null)
    riskEvaluationPort.getRiskProfileByUserId.mockResolvedValueOnce(null).mockResolvedValueOnce({
      riskProfileId: 'rp-1',
      userId: USER_ID,
      trustScore: 80,
      riskTier: 'LOW',
      kycScore: 35,
      creditScore: 30,
      tenureScore: 15,
      penaltyFlags: 0,
      probabilityOfDefault: '0.0200',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 0,
      overdraftSuspended: false,
      currentOverdraftLimit: Money.fromDb('500.0000'),
      version: 1,
      evaluatedAt: NOW,
      updatedAt: NOW,
      lastEvaluatedCycle: null,
    })

    await expect(adapter.executeInTransaction(async () => 'done')).resolves.toBe('done')
    await expect(adapter.getPendingHoldTotal(TX, SRC_ID)).resolves.toEqual(Money.fromDb('50.0000'))
    await expect(adapter.getDailyTransferTotalUtc(TX, SRC_ID, NOW, NOW)).resolves.toEqual(
      Money.fromDb('100.0000'),
    )
    await expect(adapter.getDailyOutboundTotalForUserUtc(TX, USER_ID, NOW, NOW)).resolves.toEqual(
      Money.fromDb('150.0000'),
    )
    await expect(adapter.findTransferById('tr-missing')).resolves.toBeNull()
    await expect(adapter.getEffectiveOverdraftLimit(USER_ID)).resolves.toBeUndefined()
    await expect(adapter.getEffectiveOverdraftLimit(USER_ID)).resolves.toEqual(
      Money.fromDb('500.0000'),
    )

    accountRepository.findById
      .mockResolvedValueOnce(makeAccount(SRC_ID, '3000.0000'))
      .mockResolvedValueOnce(null)
    const preFlight = await adapter.getTransferPreFlightContext(
      SRC_ID,
      { kind: 'ID', accountId: DST_ID },
      USER_ID,
      NOW,
      NOW,
    )
    expect(preFlight.source?.accountId).toBe(SRC_ID)
    expect(preFlight.destination).toBeNull()
    expect(preFlight.sourcePendingHolds).toEqual(Money.fromDb('50.0000'))
    expect(preFlight.dailyTransferTotalUtc).toEqual(Money.fromDb('100.0000'))
    expect(preFlight.dailyOutboundTotalUtc).toEqual(Money.fromDb('150.0000'))

    accountRepository.findById.mockResolvedValueOnce(makeAccount(SRC_ID, '3000.0000'))
    accountRepository.findByAccountNumber.mockResolvedValueOnce(makeAccount(DST_ID, '200.0000'))
    const preFlightByNumber = await adapter.getTransferPreFlightContext(
      SRC_ID,
      { kind: 'NUMBER', accountNumber: 'SIGMA-2' },
      USER_ID,
      NOW,
      NOW,
    )
    expect(preFlightByNumber.destination?.accountId).toBe(DST_ID)
  })

  it('locks transfer accounts and handles missing source or destination gracefully', async () => {
    accountRepository.findByIdsForUpdate
      .mockResolvedValueOnce(
        new Map([
          [SRC_ID, makeAccount(SRC_ID, '1000.0000')],
          [DST_ID, makeAccount(DST_ID, '500.0000')],
        ]),
      )
      .mockResolvedValueOnce(new Map())

    const locked = await adapter.lockAccountsForTransfer(TX, SRC_ID, {
      kind: 'ID',
      accountId: DST_ID,
    })
    expect(locked.source?.accountId).toBe(SRC_ID)
    expect(locked.destination?.accountId).toBe(DST_ID)

    const missing = await adapter.lockAccountsForTransfer(TX, SRC_ID, {
      kind: 'ID',
      accountId: DST_ID,
    })
    expect(missing).toEqual({ source: null, destination: null })

    accountRepository.findIdByAccountNumber
      .mockResolvedValueOnce(DST_ID)
      .mockResolvedValueOnce(null)
    accountRepository.findByIdsForUpdate
      .mockResolvedValueOnce(
        new Map([
          [SRC_ID, makeAccount(SRC_ID, '1000.0000')],
          [DST_ID, makeAccount(DST_ID, '500.0000')],
        ]),
      )
      .mockResolvedValueOnce(new Map([[SRC_ID, makeAccount(SRC_ID, '1000.0000')]]))

    const lockedByNumber = await adapter.lockAccountsForTransfer(TX, SRC_ID, {
      kind: 'NUMBER',
      accountNumber: 'SIGMA-2',
    })
    expect(accountRepository.findIdByAccountNumber).toHaveBeenCalledWith('SIGMA-2', TX)
    expect(accountRepository.findByIdsForUpdate).toHaveBeenCalledWith(TX, [SRC_ID, DST_ID])
    expect(lockedByNumber.destination?.accountId).toBe(DST_ID)

    const missingByNumber = await adapter.lockAccountsForTransfer(TX, SRC_ID, {
      kind: 'NUMBER',
      accountNumber: 'SIGMA-MISSING',
    })
    expect(accountRepository.findByIdsForUpdate).toHaveBeenLastCalledWith(TX, [SRC_ID])
    expect(missingByNumber.source?.accountId).toBe(SRC_ID)
    expect(missingByNumber.destination).toBeNull()

    const extraOwnerAccId = '770e8400-e29b-41d4-a716-446655440002'
    accountRepository.findAccountIdsByUserId.mockResolvedValueOnce([SRC_ID, extraOwnerAccId])
    accountRepository.findByIdsForUpdate.mockResolvedValueOnce(
      new Map([
        [SRC_ID, makeAccount(SRC_ID, '1000.0000')],
        [DST_ID, makeAccount(DST_ID, '500.0000')],
        [extraOwnerAccId, makeAccount(extraOwnerAccId, '250.0000')],
      ]),
    )

    const cooldownLocked = await adapter.lockAccountsForTransfer(
      TX,
      SRC_ID,
      { kind: 'ID', accountId: DST_ID },
      USER_ID,
    )
    expect(accountRepository.findAccountIdsByUserId).toHaveBeenCalledWith(USER_ID, TX)
    expect(accountRepository.findByIdsForUpdate).toHaveBeenLastCalledWith(TX, [
      SRC_ID,
      DST_ID,
      SRC_ID,
      extraOwnerAccId,
    ])
    expect(cooldownLocked.source?.accountId).toBe(SRC_ID)
    expect(cooldownLocked.destination?.accountId).toBe(DST_ID)
  })

  it('replays matching idempotency record and rejects payload mismatch in tx and outside tx', async () => {
    const context = {
      userId: USER_ID,
      method: 'POST',
      path: '/api/v1/transfers',
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestHash: 'a'.repeat(64),
    }

    idempotencyStore.findActiveRecord.mockResolvedValueOnce({
      found: true,
      requestHash: 'a'.repeat(64),
      responseStatus: 201,
      responseBody: { transferId: 'tr-1' },
      expiresAt: NOW,
    })
    await expect(adapter.checkIdempotencyInTx(TX, context, NOW)).resolves.toEqual({
      replayed: true,
      responseStatus: 201,
      responseBody: { transferId: 'tr-1' },
    })

    idempotencyStore.findActiveRecord.mockResolvedValueOnce({
      found: true,
      requestHash: 'b'.repeat(64),
      responseStatus: 201,
      responseBody: { transferId: 'tr-1' },
      expiresAt: NOW,
    })
    await expect(adapter.checkIdempotencyInTx(TX, context, NOW)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH }),
    )

    idempotencyStore.findActiveRecord.mockResolvedValueOnce({ found: false })
    idempotencyStore.deleteExpiredRecord.mockResolvedValueOnce(undefined)
    await expect(adapter.checkIdempotencyInTx(TX, context, NOW)).resolves.toBeNull()

    idempotencyStore.findActiveRecordOutsideTx.mockResolvedValueOnce({ found: false })
    await expect(adapter.findIdempotencyOutsideTx(context, NOW)).resolves.toBeNull()

    idempotencyStore.findActiveRecordOutsideTx.mockResolvedValueOnce({
      found: true,
      requestHash: 'a'.repeat(64),
      responseStatus: 201,
      responseBody: { transferId: 'tr-outside' },
      expiresAt: NOW,
    })
    await expect(adapter.findIdempotencyOutsideTx(context, NOW)).resolves.toEqual({
      replayed: true,
      responseStatus: 201,
      responseBody: { transferId: 'tr-outside' },
    })

    idempotencyStore.findActiveRecordOutsideTx.mockResolvedValueOnce({
      found: true,
      requestHash: 'b'.repeat(64),
      responseStatus: 201,
      responseBody: {},
      expiresAt: NOW,
    })
    await expect(adapter.findIdempotencyOutsideTx(context, NOW)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH }),
    )
  })

  it('applies double-entry transfer posting with and without idempotency record', async () => {
    accountRepository.updateBalanceAndVersion.mockResolvedValue(undefined)
    accountRepository.upsertDailyBalance.mockResolvedValue(undefined)
    ledgerRepository.postTransactionWithJournal.mockResolvedValue(undefined)
    idempotencyStore.saveRecord.mockResolvedValue(undefined)

    const baseInput = {
      source: {
        accountId: SRC_ID,
        accountNumber: 'SIGMA-1',
        userId: USER_ID,
        accountType: AccountType.CURRENT,
        status: AccountStatus.ACTIVE,
        currency: 'USD' as const,
        balance: Money.fromDb('1000.0000'),
        overdraftLimit: Money.fromDb('500.0000'),
        minBalanceFloor: Money.zero(),
        interestRate: '0.0000',
        freezeReasonCode: null,
        version: 1,
      },
      newSourceBalance: Money.fromDb('750.0000'),
      destination: {
        accountId: DST_ID,
        accountNumber: 'SIGMA-2',
        userId: USER_ID,
        accountType: AccountType.SAVINGS,
        status: AccountStatus.ACTIVE,
        currency: 'USD' as const,
        balance: Money.fromDb('500.0000'),
        overdraftLimit: Money.zero(),
        minBalanceFloor: Money.fromDb('100.0000'),
        interestRate: '0.0250',
        freezeReasonCode: null,
        version: 2,
      },
      newDestinationBalance: Money.fromDb('750.0000'),
      transactionId: 'tx-1',
      amount: Money.fromDb('250.0000'),
      amlFlagged: false,
      referenceNote: 'Rent',
      occurredAt: NOW,
    }

    await adapter.applyTransferPosting(TX, {
      ...baseInput,
      idempotency: {
        scope: {
          userId: USER_ID,
          method: 'POST',
          path: '/api/v1/transfers',
          idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
        requestHash: 'a'.repeat(64),
        responseStatus: 201,
        responseBody: { transferId: 'tx-1' },
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      },
    })
    expect(idempotencyStore.saveRecord).toHaveBeenCalledTimes(1)

    await adapter.applyTransferPosting(TX, baseInput)
    expect(idempotencyStore.saveRecord).toHaveBeenCalledTimes(1)
  })

  it('delegates standalone audit writes through unit of work and outbox writer', async () => {
    outboxWriter.append.mockResolvedValue(undefined)
    await adapter.recordStandaloneAudit([])
    expect(unitOfWork.run).not.toHaveBeenCalled()

    await adapter.recordStandaloneAudit([
      {
        eventId: 'ev-1',
        eventType: 'auth.forbidden_resource',
        aggregateType: 'account',
        aggregateId: SRC_ID,
        audit: {
          actorId: USER_ID,
          role: 'CUSTOMER',
          accountId: SRC_ID,
          action: 'auth.forbidden_resource',
          resourceType: 'account',
          resourceId: SRC_ID,
          amount: null,
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_FORBIDDEN_RESOURCE,
          requestId: 'req-1',
          occurredAt: NOW.toISOString(),
        },
        data: {},
      },
    ])
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)
  })
})
