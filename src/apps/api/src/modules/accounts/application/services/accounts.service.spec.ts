import { createMock } from '@golevelup/ts-vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import { AccountStatus } from '@/modules/accounts/domain/accounts.constants.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountKycStatusPort } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const NOW = new Date('2026-12-10T12:00:00.000Z')
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const IDEMP_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const HASH = 'a'.repeat(64)

function makeCurrentAccount(overrides?: {
  userId?: string
  balance?: string
  overdraftLimit?: string
  status?: (typeof AccountStatus)[keyof typeof AccountStatus]
  version?: number
}): AccountAggregate {
  return AccountAggregate.reconstitute({
    id: ACCOUNT_ID,
    accountNumber: 'SIGMA-550E8400',
    userId: overrides?.userId ?? USER_ID,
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

describe('accounts service (SR-2.1..2.3, SR-3.1..3.3, DR-1..3)', () => {
  let unitOfWork: DeepMocked<AccountsUnitOfWorkPort>
  let accountRepository: DeepMocked<AccountRepositoryPort>
  let ledgerRepository: DeepMocked<LedgerRepositoryPort>
  let idempotencyStore: DeepMocked<IdempotencyStorePort>
  let riskEvaluationPort: DeepMocked<RiskEvaluationPort>
  let kycStatusPort: DeepMocked<AccountKycStatusPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let service: AccountsService

  beforeEach(() => {
    unitOfWork = createMock<AccountsUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))
    accountRepository = createMock<AccountRepositoryPort>()
    accountRepository.create.mockResolvedValue(undefined)
    accountRepository.setOpeningBalance.mockResolvedValue(undefined)
    accountRepository.updateBalanceAndVersion.mockResolvedValue(undefined)
    accountRepository.upsertDailyBalance.mockResolvedValue(undefined)
    ledgerRepository = createMock<LedgerRepositoryPort>()
    ledgerRepository.getPendingHoldTotal.mockResolvedValue(Money.zero())
    ledgerRepository.getPendingHoldTotalsForAccounts.mockResolvedValue(new Map())
    ledgerRepository.getDailyWithdrawalTotalUtc.mockResolvedValue(Money.zero())
    ledgerRepository.postTransactionWithJournal.mockResolvedValue(undefined)
    idempotencyStore = createMock<IdempotencyStorePort>()
    idempotencyStore.findActiveRecord.mockResolvedValue({ found: false })
    idempotencyStore.findActiveRecordOutsideTx.mockResolvedValue({ found: false })
    idempotencyStore.deleteExpiredRecord.mockResolvedValue(undefined)
    idempotencyStore.saveRecord.mockResolvedValue(undefined)
    riskEvaluationPort = createMock<RiskEvaluationPort>()
    riskEvaluationPort.getRiskProfileByUserId.mockResolvedValue({
      riskProfileId: 'rp-1',
      userId: USER_ID,
      trustScore: 88,
      riskTier: 'LOW',
      kycScore: 38,
      creditScore: 30,
      tenureScore: 20,
      penaltyFlags: 0,
      probabilityOfDefault: '0.0200',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 0,
      overdraftSuspended: false,
      currentOverdraftLimit: Money.fromDb('500.0000'),
      version: 1,
      evaluatedAt: NOW,
      updatedAt: NOW,
      lastEvaluatedCycle: '2026-12',
    })
    kycStatusPort = createMock<AccountKycStatusPort>()
    kycStatusPort.getOwnerKycStatus.mockResolvedValue({ kycVerified: true })
    outboxWriter = createMock<OutboxWriterPort>()
    outboxWriter.append.mockResolvedValue(undefined)
    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(NOW)
    idGenerator = createMock<IdGeneratorPort>()
    let idSeq = 0
    idGenerator.nextId.mockImplementation(() => `550e8400-e29b-41d4-a716-44665544000${++idSeq}`)

    service = new AccountsService(
      unitOfWork,
      accountRepository,
      ledgerRepository,
      idempotencyStore,
      riskEvaluationPort,
      kycStatusPort,
      outboxWriter,
      clock,
      idGenerator,
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('createAccount', () => {
    it('creates CURRENT with and without opening deposit and lets BANK_STAFF target ownerUserId', async () => {
      riskEvaluationPort.evaluateAccountOpening.mockResolvedValue({
        eligible: true,
        trustScore: 88,
        riskTier: 'LOW',
        overdraftLimit: Money.fromDb('500.0000'),
        overdraftSuspended: false,
      })

      const withDeposit = await service.createAccount({
        actorId: USER_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req-create-1',
        accountType: AccountType.CURRENT,
        openingDeposit: '250.00',
      })
      expect(withDeposit.balance).toBe('250.0000')
      expect(riskEvaluationPort.evaluateAccountOpening).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: USER_ID,
          accountType: AccountType.CURRENT,
        }),
        TX,
      )
      expect(ledgerRepository.postTransactionWithJournal).toHaveBeenCalledTimes(1)

      const staffCreated = await service.createAccount({
        actorId: '44444444-4444-4444-8444-444444444444',
        actorRole: Role.BANK_STAFF,
        requestId: 'req-create-staff',
        accountType: AccountType.CURRENT,
        ownerUserId: USER_ID,
      })
      expect(staffCreated.userId).toBe(USER_ID)
      expect(staffCreated.balance).toBe('0.0000')
    })

    it('rejects missing owner user with ERR_NOT_FOUND and CUSTOMER targeting another user with ERR_FORBIDDEN_RESOURCE', async () => {
      kycStatusPort.getOwnerKycStatus.mockResolvedValueOnce(null)
      await expect(
        service.createAccount({
          actorId: '44444444-4444-4444-8444-444444444444',
          actorRole: Role.BANK_STAFF,
          requestId: 'req-missing-user',
          accountType: AccountType.CURRENT,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

      outboxWriter.append.mockRejectedValueOnce(new Error('secondary audit down'))
      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-forb-1',
          accountType: AccountType.CURRENT,
          ownerUserId: OTHER_USER_ID,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))
    })

    it('rejects SAVINGS with openingDeposit < $100.00 and propagates risk errors', async () => {
      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-sav-low',
          accountType: AccountType.SAVINGS,
          openingDeposit: '99.99',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

      riskEvaluationPort.evaluateAccountOpening.mockRejectedValueOnce(
        new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED),
      )
      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-kyc',
          accountType: AccountType.CURRENT,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )

      riskEvaluationPort.evaluateAccountOpening.mockRejectedValueOnce(
        new DomainError(ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED),
      )
      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-risk',
          accountType: AccountType.CURRENT,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }),
      )
    })
  })

  describe('getAccountById, listMyAccounts, and getTransactionHistory', () => {
    it('handles not-found, non-owner block, owner read, and fallback risk tiers', async () => {
      accountRepository.findById.mockResolvedValueOnce(null)
      await expect(
        service.getAccountById({
          accountId: ACCOUNT_ID,
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-404',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

      accountRepository.findById.mockResolvedValueOnce(
        makeCurrentAccount({ userId: OTHER_USER_ID }),
      )
      await expect(
        service.getAccountById({
          accountId: ACCOUNT_ID,
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-get-forb',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

      accountRepository.findById.mockResolvedValueOnce(
        makeCurrentAccount({ overdraftLimit: '200.0000' }),
      )
      riskEvaluationPort.getRiskProfileByUserId.mockResolvedValueOnce(null)
      const view = await service.getAccountById({
        accountId: ACCOUNT_ID,
        actorId: USER_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req-get-ok',
      })
      expect(view.trustTier).toBe('MEDIUM')
    })

    it('lists empty and populated paginated accounts with fallback tier', async () => {
      accountRepository.findByUserIdPaginated.mockResolvedValueOnce({ items: [], total: 0 })
      const empty = await service.listMyAccounts({ userId: USER_ID, page: 1, pageSize: 20 })
      expect(empty.data).toEqual([])
      expect(ledgerRepository.getPendingHoldTotalsForAccounts).not.toHaveBeenCalled()

      accountRepository.findByUserIdPaginated.mockResolvedValueOnce({
        items: [makeCurrentAccount({ overdraftLimit: '0.0000' })],
        total: 1,
      })
      riskEvaluationPort.getRiskProfileByUserId.mockResolvedValueOnce(null)
      const populated = await service.listMyAccounts({ userId: USER_ID, page: 1, pageSize: 20 })
      expect(populated.data[0]?.trustTier).toBe('HIGH')
    })

    it('enforces date range, account ownership, empty scope, and valid/invalid cursors on history', async () => {
      await expect(
        service.getTransactionHistory({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-hist-date',
          pageSize: 20,
          from: '2026-12-12T00:00:00.000Z',
          to: '2026-12-10T00:00:00.000Z',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DATE_RANGE }))

      accountRepository.findAccountIdsByUserId.mockResolvedValueOnce([])
      const emptyHistory = await service.getTransactionHistory({
        actorId: USER_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req-hist-empty',
        pageSize: 20,
      })
      expect(emptyHistory).toEqual({ object: 'list', data: [], nextCursor: null, hasMore: false })

      accountRepository.findById.mockResolvedValueOnce(null)
      await expect(
        service.getTransactionHistory({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-hist-404',
          accountId: ACCOUNT_ID,
          pageSize: 20,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

      accountRepository.findById.mockResolvedValueOnce(
        makeCurrentAccount({ userId: OTHER_USER_ID }),
      )
      await expect(
        service.getTransactionHistory({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-hist-403',
          accountId: ACCOUNT_ID,
          pageSize: 20,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

      await expect(
        service.getTransactionHistory({
          actorId: USER_ID,
          actorRole: Role.BANK_STAFF,
          requestId: 'req-hist-badcur',
          pageSize: 20,
          cursor: 'not-valid-base64-json',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_VALIDATION_FAILED }))

      const validCursor = Buffer.from(
        JSON.stringify({
          createdAt: NOW.toISOString(),
          transactionId: '770e8400-e29b-41d4-a716-446655440001',
        }),
        'utf8',
      ).toString('base64url')

      ledgerRepository.findTransactionHistory.mockResolvedValueOnce({
        items: [
          {
            transactionId: '770e8400-e29b-41d4-a716-446655440001',
            fromAccountId: null,
            toAccountId: ACCOUNT_ID,
            merchantId: null,
            invoiceReference: null,
            amount: Money.fromDb('100.0000'),
            feeAmount: Money.zero(),
            totalAmount: Money.fromDb('100.0000'),
            currency: 'USD',
            transactionType: 'DEPOSIT',
            status: 'COMPLETED',
            referenceNote: null,
            amlFlagged: false,
            balanceAfter: null,
            createdAt: NOW,
            settledAt: null,
          },
        ],
        hasMore: false,
      })

      accountRepository.findAccountIdsByUserId.mockResolvedValueOnce([])
      const staffHistory = await service.getTransactionHistory({
        actorId: USER_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req-hist-staff',
        cursor: validCursor,
        pageSize: 10,
      })
      expect(staffHistory.nextCursor).toBeNull()
      expect(staffHistory.data[0]?.balanceAfter).toBeNull()
      expect(staffHistory.data[0]?.settledAt).toBeNull()
    })
  })

  describe('deposit and withdraw branches', () => {
    it('handles deposit not-found, forbidden, frozen, mismatch, ceiling, and TX_ROLLBACK replay recovery', async () => {
      const cmd = {
        accountId: ACCOUNT_ID,
        actorId: USER_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req-dep',
        amount: '100.00',
        idempotency: {
          userId: USER_ID,
          method: 'POST',
          path: `/api/v1/accounts/${ACCOUNT_ID}/deposits`,
          idempotencyKey: IDEMP_KEY,
          requestHash: HASH,
        },
      }

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(null)
      await expect(service.deposit(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ userId: OTHER_USER_ID }),
      )
      await expect(service.deposit(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ status: AccountStatus.FROZEN }),
      )
      await expect(service.deposit(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(makeCurrentAccount())
      idempotencyStore.findActiveRecord.mockResolvedValueOnce({
        found: true,
        requestHash: 'b'.repeat(64),
        responseStatus: 201,
        responseBody: {},
        expiresAt: new Date('2026-12-02T00:00:00.000Z'),
      })
      await expect(service.deposit(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(makeCurrentAccount())
      idempotencyStore.saveRecord.mockRejectedValueOnce(new DomainError(ErrorCode.ERR_TX_ROLLBACK))
      idempotencyStore.findActiveRecordOutsideTx.mockResolvedValueOnce({
        found: true,
        requestHash: HASH,
        responseStatus: 201,
        responseBody: { transactionId: 'recovered' },
        expiresAt: new Date('2026-12-02T00:00:00.000Z'),
      })
      await expect(service.deposit(cmd)).resolves.toEqual({
        replayed: true,
        status: 201,
        body: { transactionId: 'recovered' },
      })

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(makeCurrentAccount())
      await expect(service.deposit({ ...cmd, amount: '50000.01' })).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED }),
      )
    })

    it('handles withdraw not-found, forbidden, frozen, replay, mismatch, daily limit, and TX_ROLLBACK recovery', async () => {
      const cmd = {
        accountId: ACCOUNT_ID,
        actorId: USER_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req-wd',
        amount: '400.00',
        idempotency: {
          userId: USER_ID,
          method: 'POST',
          path: `/api/v1/accounts/${ACCOUNT_ID}/withdrawals`,
          idempotencyKey: IDEMP_KEY,
          requestHash: HASH,
        },
      }

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(null)
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ userId: OTHER_USER_ID }),
      )
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ status: AccountStatus.CLOSED }),
      )
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(makeCurrentAccount())
      idempotencyStore.findActiveRecord.mockResolvedValueOnce({
        found: true,
        requestHash: HASH,
        responseStatus: 201,
        responseBody: { transactionId: 'wd-replay' },
        expiresAt: new Date('2026-12-02T00:00:00.000Z'),
      })
      await expect(service.withdraw(cmd)).resolves.toEqual({
        replayed: true,
        status: 201,
        body: { transactionId: 'wd-replay' },
      })

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(makeCurrentAccount())
      idempotencyStore.findActiveRecord.mockResolvedValueOnce({
        found: true,
        requestHash: 'b'.repeat(64),
        responseStatus: 201,
        responseBody: {},
        expiresAt: new Date('2026-12-02T00:00:00.000Z'),
      })
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ balance: '5000.0000' }),
      )
      ledgerRepository.getDailyWithdrawalTotalUtc.mockResolvedValueOnce(Money.fromDb('1600.0100'))
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_DAILY_LIMIT_EXCEEDED }),
      )

      accountRepository.findByIdForUpdate.mockResolvedValueOnce(
        makeCurrentAccount({ balance: '5000.0000' }),
      )
      idempotencyStore.saveRecord.mockRejectedValueOnce(new DomainError(ErrorCode.ERR_TX_ROLLBACK))
      idempotencyStore.findActiveRecordOutsideTx.mockResolvedValueOnce({
        found: true,
        requestHash: 'b'.repeat(64),
        responseStatus: 201,
        responseBody: {},
        expiresAt: new Date('2026-12-02T00:00:00.000Z'),
      })
      await expect(service.withdraw(cmd)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH }),
      )
    })
  })

  describe('opening ceiling and staff history lookup fixes', () => {
    it('rejects createAccount openingDeposit > $50,000.00, emits null-accountId aml.flagged outbox, and never creates account', async () => {
      idGenerator.nextId.mockReturnValueOnce('99999999-9999-4999-8999-999999999999')

      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-open-ceiling',
          accountType: AccountType.CURRENT,
          openingDeposit: '50000.01',
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED }),
      )

      expect(accountRepository.create).not.toHaveBeenCalled()
      expect(riskEvaluationPort.getRiskProfileByUserId).not.toHaveBeenCalled()
      expect(outboxWriter.append).toHaveBeenCalledWith(
        TX,
        expect.arrayContaining([
          expect.objectContaining({
            eventType: 'aml.flagged',
            aggregateId: USER_ID,
            audit: expect.objectContaining({
              accountId: null,
              resourceId: null,
              reasonCode: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED,
            }),
          }),
        ]),
      )
    })

    it('throws ERR_NOT_FOUND when BANK_STAFF queries transaction history for non-existent accountId', async () => {
      accountRepository.findById.mockResolvedValueOnce(null)

      await expect(
        service.getTransactionHistory({
          actorId: OTHER_USER_ID,
          actorRole: Role.BANK_STAFF,
          requestId: 'req-staff-missing',
          pageSize: 20,
          accountId: ACCOUNT_ID,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

      expect(ledgerRepository.findTransactionHistory).not.toHaveBeenCalled()
    })

    it('executes risk evaluation inside unitOfWork tx so accountRepository failure rolls back atomically', async () => {
      riskEvaluationPort.evaluateAccountOpening.mockResolvedValueOnce({
        eligible: true,
        trustScore: 88,
        riskTier: 'LOW',
        overdraftLimit: Money.fromDb('500.0000'),
        overdraftSuspended: false,
      })
      accountRepository.create.mockRejectedValueOnce(new DomainError(ErrorCode.ERR_TX_ROLLBACK))

      await expect(
        service.createAccount({
          actorId: USER_ID,
          actorRole: Role.CUSTOMER,
          requestId: 'req-tx-atomicity',
          accountType: AccountType.CURRENT,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))

      expect(riskEvaluationPort.evaluateAccountOpening).toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER_ID }),
        TX,
      )
      expect(outboxWriter.append).not.toHaveBeenCalled()
    })
  })
})
