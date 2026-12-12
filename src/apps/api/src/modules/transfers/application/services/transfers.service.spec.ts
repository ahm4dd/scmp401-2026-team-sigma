import { createMock } from '@golevelup/ts-vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TransfersService } from '@/modules/transfers/application/services/transfers.service.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  AccountLedgerPort,
  AccountLedgerSnapshot,
} from '@/modules/accounts/application/ports/account-ledger.port.js'
import type { RecoveryCooldownPort } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const NOW = new Date('2026-12-10T12:00:00.000Z')
const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'
const USER_C = '33333333-3333-4333-8333-333333333333'
const SRC_ID = '550e8400-e29b-41d4-a716-446655440000'
const DST_ID = '660e8400-e29b-41d4-a716-446655440001'
const IDEMP_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const HASH = 'a'.repeat(64)

function makeSnapshot(overrides?: Partial<AccountLedgerSnapshot>): AccountLedgerSnapshot {
  return {
    accountId: overrides?.accountId ?? SRC_ID,
    accountNumber: overrides?.accountNumber ?? 'SIGMA-000001',
    userId: overrides?.userId ?? USER_A,
    accountType: overrides?.accountType ?? AccountType.CURRENT,
    status: overrides?.status ?? 'ACTIVE',
    currency: 'USD',
    balance: overrides?.balance ?? Money.fromDb('4000.0000'),
    overdraftLimit: overrides?.overdraftLimit ?? Money.fromDb('500.0000'),
    minBalanceFloor: overrides?.minBalanceFloor ?? Money.zero(),
    interestRate: overrides?.interestRate ?? '0.0000',
    freezeReasonCode: overrides?.freezeReasonCode ?? null,
    version: overrides?.version ?? 1,
  }
}

const createBaseCommand = (
  overrides?: Partial<Parameters<TransfersService['createTransfer']>[0]>,
) => ({
  actorId: USER_A,
  actorRole: Role.CUSTOMER,
  requestId: 'req-tr-1',
  fromAccountId: SRC_ID,
  toAccountId: DST_ID,
  amount: '250.00',
  idempotency: {
    userId: USER_A,
    method: 'POST',
    path: '/api/v1/transfers',
    idempotencyKey: IDEMP_KEY,
    requestHash: HASH,
  },
  ...overrides,
})

describe('transfers service (SR-3.4, SR-1.4, DR-2)', () => {
  let accountLedgerPort: DeepMocked<AccountLedgerPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let stepUpMfaPort: DeepMocked<StepUpMfaPort>
  let recoveryCooldownPort: DeepMocked<RecoveryCooldownPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let service: TransfersService

  beforeEach(() => {
    accountLedgerPort = createMock<AccountLedgerPort>()
    accountLedgerPort.executeInTransaction.mockImplementation(async (work) => work(TX))
    accountLedgerPort.findIdempotencyOutsideTx.mockResolvedValue(null)
    accountLedgerPort.checkIdempotencyInTx.mockResolvedValue(null)
    accountLedgerPort.getPendingHoldTotal.mockResolvedValue(Money.zero())
    accountLedgerPort.getEffectiveOverdraftLimit.mockResolvedValue(Money.fromDb('500.0000'))
    accountLedgerPort.getDailyTransferTotalUtc.mockResolvedValue(Money.zero())
    accountLedgerPort.getDailyOutboundTotalForUserUtc.mockResolvedValue(Money.zero())
    accountLedgerPort.getTransferPreFlightContext.mockResolvedValue({
      source: makeSnapshot({ balance: Money.fromDb('5000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
    })
    accountLedgerPort.applyTransferPosting.mockResolvedValue(undefined)
    accountLedgerPort.recordStandaloneAudit.mockResolvedValue(undefined)

    outboxWriter = createMock<OutboxWriterPort>()
    outboxWriter.append.mockResolvedValue(undefined)

    stepUpMfaPort = createMock<StepUpMfaPort>()
    stepUpMfaPort.verifyAndConsume.mockRejectedValue(
      new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED),
    )

    recoveryCooldownPort = createMock<RecoveryCooldownPort>()
    recoveryCooldownPort.getCooldownStatus.mockResolvedValue({
      active: false,
      cooldownUntil: null,
      dailyOutboundCap: '200.0000',
    })

    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(NOW)

    idGenerator = createMock<IdGeneratorPort>()
    let seq = 0
    idGenerator.nextId.mockImplementation(() => `770e8400-e29b-41d4-a716-44665544000${++seq}`)

    service = new TransfersService(
      accountLedgerPort,
      outboxWriter,
      stepUpMfaPort,
      recoveryCooldownPort,
      clock,
      idGenerator,
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('rejects self-transfers BEFORE opening a DB transaction', async () => {
    await expect(
      service.createTransfer(createBaseCommand({ toAccountId: SRC_ID })),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED }),
    )

    expect(accountLedgerPort.executeInTransaction).not.toHaveBeenCalled()
  })

  it('requires valid step-up MFA token strictly above $2,500.00, normalizes amount.toDb(), and skips verifyAndConsume when pre-flight domain checks fail', async () => {
    await expect(
      service.createTransfer(createBaseCommand({ amount: '2500.01' })),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    expect(stepUpMfaPort.verifyAndConsume).toHaveBeenCalledWith({
      userId: USER_A,
      role: Role.CUSTOMER,
      token: undefined,
      requestId: 'req-tr-1',
      payload: {
        action: 'TRANSFER',
        fromAccountId: SRC_ID,
        toAccountId: DST_ID,
        amount: '2500.0100',
      },
    })
    expect(accountLedgerPort.executeInTransaction).not.toHaveBeenCalled()
    expect(accountLedgerPort.recordStandaloneAudit).toHaveBeenCalledTimes(1)

    // Pre-flight insufficient funds fails BEFORE calling single-use verifyAndConsume
    vi.clearAllMocks()
    accountLedgerPort.findIdempotencyOutsideTx.mockResolvedValue(null)
    recoveryCooldownPort.getCooldownStatus.mockResolvedValue({
      active: false,
      cooldownUntil: null,
      dailyOutboundCap: '200.0000',
    })
    accountLedgerPort.getEffectiveOverdraftLimit.mockResolvedValue(Money.fromDb('500.0000'))
    accountLedgerPort.getTransferPreFlightContext.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('100.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
    })
    await expect(
      service.createTransfer(createBaseCommand({ amount: '3000', stepUpToken: 'step-up-valid' })),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))
    expect(stepUpMfaPort.verifyAndConsume).not.toHaveBeenCalled()
    expect(accountLedgerPort.executeInTransaction).not.toHaveBeenCalled()

    // Pre-flight non-owner source and missing source fail BEFORE calling verifyAndConsume
    accountLedgerPort.getTransferPreFlightContext.mockResolvedValueOnce({
      source: makeSnapshot({ userId: USER_B, balance: Money.fromDb('5000.0000') }),
      destination: makeSnapshot({ accountId: DST_ID, userId: USER_B }),
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
    })
    await expect(
      service.createTransfer(createBaseCommand({ amount: '3000', stepUpToken: 'step-up-valid' })),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))
    expect(stepUpMfaPort.verifyAndConsume).not.toHaveBeenCalled()

    accountLedgerPort.getTransferPreFlightContext.mockResolvedValueOnce({
      source: null,
      destination: null,
      sourcePendingHolds: Money.zero(),
      dailyTransferTotalUtc: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
    })
    await expect(
      service.createTransfer(createBaseCommand({ amount: '3000', stepUpToken: 'step-up-valid' })),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
    expect(stepUpMfaPort.verifyAndConsume).not.toHaveBeenCalled()

    // Un-normalized amount string ("3000") is normalized to "3000.0000" when verifying step-up token
    stepUpMfaPort.verifyAndConsume.mockResolvedValueOnce(undefined)
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('4000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
    })

    const result = await service.createTransfer(
      createBaseCommand({ amount: '3000', stepUpToken: 'step-up-valid' }),
    )
    expect(stepUpMfaPort.verifyAndConsume).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ amount: '3000.0000' }),
      }),
    )
    expect(result).toEqual({
      replayed: false,
      body: expect.objectContaining({
        amount: '3000.0000',
        balanceAfter: '1000.0000',
      }),
    })
  })

  it('executes atomic transfer at exact $2,500.00 boundary and replays in/outside tx', async () => {
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('3000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
    })

    const result = await service.createTransfer(createBaseCommand({ amount: '2500.00' }))
    expect(result).toEqual({
      replayed: false,
      body: expect.objectContaining({
        fromAccountId: SRC_ID,
        toAccountId: DST_ID,
        amount: '2500.0000',
        balanceAfter: '500.0000',
      }),
    })
    expect(accountLedgerPort.applyTransferPosting).toHaveBeenCalledTimes(1)
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)

    accountLedgerPort.findIdempotencyOutsideTx.mockResolvedValueOnce({
      replayed: true,
      responseStatus: 201,
      responseBody: { transferId: 'tr-cached' },
    })
    await expect(service.createTransfer(createBaseCommand({ amount: '2500.00' }))).resolves.toEqual(
      {
        replayed: true,
        status: 201,
        body: { transferId: 'tr-cached' },
      },
    )

    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot(),
      destination: makeSnapshot({ accountId: DST_ID, userId: USER_B }),
    })
    accountLedgerPort.checkIdempotencyInTx.mockResolvedValueOnce({
      replayed: true,
      responseStatus: 201,
      responseBody: { transferId: 'tr-in-tx' },
    })
    await expect(service.createTransfer(createBaseCommand({ amount: '250.00' }))).resolves.toEqual({
      replayed: true,
      status: 201,
      body: { transferId: 'tr-in-tx' },
    })
  })

  it('handles missing source, non-owner source, missing destination, recovery cooldown, and TX_ROLLBACK recovery', async () => {
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: null,
      destination: null,
    })
    await expect(service.createTransfer(createBaseCommand())).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }),
    )

    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ userId: USER_B }),
      destination: makeSnapshot({ accountId: DST_ID, userId: USER_B }),
    })
    await expect(service.createTransfer(createBaseCommand())).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }),
    )

    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot(),
      destination: null,
    })
    await expect(service.createTransfer(createBaseCommand())).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT }),
    )

    recoveryCooldownPort.getCooldownStatus.mockResolvedValueOnce({
      active: true,
      cooldownUntil: NOW,
      dailyOutboundCap: '200.0000',
    })
    accountLedgerPort.getDailyOutboundTotalForUserUtc.mockResolvedValueOnce(
      Money.fromDb('150.0000'),
    )
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('1000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        userId: USER_B,
        balance: Money.fromDb('100.0000'),
      }),
    })
    await expect(
      service.createTransfer(createBaseCommand({ amount: '50.01' })),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT }))

    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot(),
      destination: makeSnapshot({ accountId: DST_ID, userId: USER_B }),
    })
    accountLedgerPort.applyTransferPosting.mockRejectedValueOnce(
      new DomainError(ErrorCode.ERR_TX_ROLLBACK),
    )
    accountLedgerPort.findIdempotencyOutsideTx.mockResolvedValueOnce(null).mockResolvedValueOnce({
      replayed: true,
      responseStatus: 201,
      responseBody: { transferId: 'tr-recovered' },
    })
    await expect(service.createTransfer(createBaseCommand())).resolves.toEqual({
      replayed: true,
      status: 201,
      body: { transferId: 'tr-recovered' },
    })
  })

  it('returns transfer receipts by role/ownership and rejects missing or unauthorized reads', async () => {
    accountLedgerPort.findTransferById.mockResolvedValueOnce(null)
    await expect(
      service.getTransferById({
        transferId: 'tr-missing',
        actorId: USER_A,
        actorRole: Role.CUSTOMER,
        requestId: 'req-404',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

    accountLedgerPort.findTransferById.mockResolvedValue({
      transferId: 'tr-1',
      transactionId: 'tr-1',
      fromAccountId: SRC_ID,
      toAccountId: DST_ID,
      sourceUserId: USER_A,
      destinationUserId: USER_B,
      status: 'COMPLETED',
      amount: Money.fromDb('100.0000'),
      currency: 'USD',
      sourceBalanceAfter: Money.fromDb('900.0000'),
      destinationBalanceAfter: Money.fromDb('600.0000'),
      amlFlagged: false,
      referenceNote: null,
      createdAt: NOW,
    })

    accountLedgerPort.recordStandaloneAudit.mockRejectedValueOnce(new Error('audit down'))
    await expect(
      service.getTransferById({
        transferId: 'tr-1',
        actorId: USER_C,
        actorRole: Role.CUSTOMER,
        requestId: 'req-forb',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

    const senderView = await service.getTransferById({
      transferId: 'tr-1',
      actorId: USER_A,
      actorRole: Role.CUSTOMER,
      requestId: 'req-src',
    })
    expect(senderView.balanceAfter).toBe('900.0000')

    const recipientView = await service.getTransferById({
      transferId: 'tr-1',
      actorId: USER_B,
      actorRole: Role.CUSTOMER,
      requestId: 'req-dest',
    })
    expect(recipientView.balanceAfter).toBe('600.0000')

    const staffView = await service.getTransferById({
      transferId: 'tr-1',
      actorId: USER_C,
      actorRole: Role.BANK_STAFF,
      requestId: 'req-staff',
    })
    expect(staffView.balanceAfter).toBeNull()

    accountLedgerPort.findTransferById.mockResolvedValueOnce({
      transferId: 'tr-pending',
      transactionId: 'tr-pending',
      fromAccountId: SRC_ID,
      toAccountId: DST_ID,
      sourceUserId: USER_A,
      destinationUserId: USER_B,
      status: 'PENDING_SETTLEMENT',
      amount: Money.fromDb('100.0000'),
      currency: 'USD',
      sourceBalanceAfter: null,
      destinationBalanceAfter: null,
      amlFlagged: false,
      referenceNote: null,
      createdAt: NOW,
    })
    const pendingView = await service.getTransferById({
      transferId: 'tr-pending',
      actorId: USER_A,
      actorRole: Role.CUSTOMER,
      requestId: 'req-pending',
    })
    expect(pendingView.balanceAfter).toBeNull()
  })

  it('passes actorId as cooldownOwnerUserId to lockAccountsForTransfer during recovery cooldown', async () => {
    recoveryCooldownPort.getCooldownStatus.mockResolvedValueOnce({
      active: true,
      cooldownUntil: NOW,
      dailyOutboundCap: '200.0000',
    })
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: null,
      destination: null,
    })

    await expect(service.createTransfer(createBaseCommand())).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }),
    )

    expect(accountLedgerPort.lockAccountsForTransfer).toHaveBeenCalledWith(
      TX,
      SRC_ID,
      { kind: 'ID', accountId: DST_ID },
      USER_A,
    )
  })

  it('supports transfers via toAccountNumber including step-up binding, missing destination, and self-transfer detection', async () => {
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('1000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        accountNumber: 'SIGMA-000002',
        userId: USER_B,
        balance: Money.fromDb('200.0000'),
      }),
    })

    const created = await service.createTransfer(
      createBaseCommand({
        toAccountId: undefined,
        toAccountNumber: 'SIGMA-000002',
        amount: '150.00',
      }),
    )
    expect(accountLedgerPort.lockAccountsForTransfer).toHaveBeenCalledWith(
      TX,
      SRC_ID,
      { kind: 'NUMBER', accountNumber: 'SIGMA-000002' },
      undefined,
    )
    expect(created).toEqual({
      replayed: false,
      body: expect.objectContaining({
        toAccountId: DST_ID,
        amount: '150.0000',
      }),
    })

    // High-value transfer binds toAccountNumber into StepUpMfaPort
    stepUpMfaPort.verifyAndConsume.mockResolvedValueOnce(undefined)
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('4000.0000') }),
      destination: makeSnapshot({
        accountId: DST_ID,
        accountNumber: 'SIGMA-000002',
        userId: USER_B,
        balance: Money.fromDb('200.0000'),
      }),
    })
    await service.createTransfer(
      createBaseCommand({
        toAccountId: undefined,
        toAccountNumber: 'SIGMA-000002',
        amount: '3000.00',
        stepUpToken: 'step-up-num',
      }),
    )
    expect(stepUpMfaPort.verifyAndConsume).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: {
          action: 'TRANSFER',
          fromAccountId: SRC_ID,
          toAccountNumber: 'SIGMA-000002',
          amount: '3000.0000',
        },
      }),
    )

    // Unknown toAccountNumber returns uniform 422 ERR_INVALID_DESTINATION_ACCOUNT
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('1000.0000') }),
      destination: null,
    })
    await expect(
      service.createTransfer(
        createBaseCommand({ toAccountId: undefined, toAccountNumber: 'SIGMA-999999' }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT }),
    )

    // Self-transfer via own account number returns 422 ERR_SELF_TRANSFER_NOT_ALLOWED
    accountLedgerPort.lockAccountsForTransfer.mockResolvedValueOnce({
      source: makeSnapshot({ balance: Money.fromDb('1000.0000') }),
      destination: makeSnapshot({ accountId: SRC_ID, accountNumber: 'SIGMA-000001' }),
    })
    await expect(
      service.createTransfer(
        createBaseCommand({ toAccountId: undefined, toAccountNumber: 'SIGMA-000001' }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED }),
    )
  })
})
