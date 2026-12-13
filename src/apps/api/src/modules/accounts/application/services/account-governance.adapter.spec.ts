import { describe, expect, it, vi } from 'vitest'

import { AccountGovernanceAdapter } from '@/modules/accounts/application/services/account-governance.adapter.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { SessionRevocationPort } from '@/modules/auth/application/ports/session-revocation.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const TX = Object.freeze({}) as TransactionContext
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const OWNER_ID = '22222222-2222-4222-8222-222222222222'
const ACTOR_ID = '33333333-3333-4333-8333-333333333333'
const EVENT_ID = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-12-12T10:00:00.000Z')

function makeAggregate(status: 'ACTIVE' | 'FROZEN' = 'ACTIVE', version = 2): AccountAggregate {
  return AccountAggregate.reconstitute({
    id: ACCOUNT_ID,
    accountNumber: '1000000001',
    userId: OWNER_ID,
    accountType: AccountType.CURRENT,
    status,
    currency: 'USD',
    balance: Money.fromDb('500.0000'),
    overdraftLimit: Money.fromDb('100.0000'),
    minBalanceFloor: Money.zero(),
    interestRate: '0.0000',
    freezeReasonCode: status === 'FROZEN' ? 'FRAUD_SUSPECTED' : null,
    version,
    createdAt: NOW,
    updatedAt: NOW,
  })
}

function createHarness(
  account: AccountAggregate | null = makeAggregate(),
  otherFrozenAccounts = 0,
) {
  const unitOfWork: AccountsUnitOfWorkPort = {
    run: vi.fn(async (work) => work(TX)),
  }
  const accountRepository = {
    findById: vi.fn().mockResolvedValue(account),
    findByAccountNumber: vi.fn().mockResolvedValue(account),
    findAllByUserId: vi.fn().mockResolvedValue(account ? [account] : []),
    findByIdForUpdate: vi.fn().mockResolvedValue(account),
    updateStatusAndVersion: vi.fn().mockResolvedValue(undefined),
    countFrozenByUserId: vi.fn().mockResolvedValue(otherFrozenAccounts),
  } as unknown as AccountRepositoryPort

  const ledgerRepository = {
    getPendingHoldTotal: vi.fn().mockResolvedValue(Money.zero()),
  } as unknown as LedgerRepositoryPort

  const riskEvaluationPort = {
    getRiskProfileByUserId: vi.fn().mockResolvedValue({
      riskTier: 'LOW',
      currentOverdraftLimit: Money.fromDb('500.0000'),
    }),
  } as unknown as RiskEvaluationPort

  const sessionRevocationPort = {
    revokeSessionsInTx: vi.fn().mockResolvedValue(['jti-1']),
    freezeUserInTx: vi.fn().mockResolvedValue(undefined),
    // Mirrors auth: the guard runs only after the user row is locked.
    releaseUserFreezeInTx: vi.fn(
      async (
        _tx: TransactionContext,
        _userId: string,
        _at: Date,
        canRelease: () => Promise<boolean>,
      ) => ((await canRelease()) ? 'ACTIVE' : 'FROZEN'),
    ),
  } as unknown as SessionRevocationPort

  const outboxWriter = {
    append: vi.fn().mockResolvedValue(undefined),
  } as unknown as OutboxWriterPort

  return {
    adapter: new AccountGovernanceAdapter(
      unitOfWork,
      accountRepository,
      ledgerRepository,
      riskEvaluationPort,
      sessionRevocationPort,
      outboxWriter,
    ),
    accountRepository,
    ledgerRepository,
    riskEvaluationPort,
    sessionRevocationPort,
    outboxWriter,
  }
}

describe('account governance adapter (SR-1.5, SR-4.4, ADR 0013)', () => {
  it('returns governance snapshot or null when account does not exist', async () => {
    const missing = createHarness(null)
    await expect(missing.adapter.getAccountGovernanceSnapshot(ACCOUNT_ID)).resolves.toBeNull()

    const present = createHarness(makeAggregate('ACTIVE', 3))
    await expect(present.adapter.getAccountGovernanceSnapshot(ACCOUNT_ID)).resolves.toEqual({
      accountId: ACCOUNT_ID,
      accountNumber: '1000000001',
      userId: OWNER_ID,
      status: 'ACTIVE',
      version: 3,
    })
  })

  it('freezes an ACTIVE account, revokes sessions in-tx, and emits account.frozen outbox event', async () => {
    const { adapter, accountRepository, sessionRevocationPort, outboxWriter } = createHarness(
      makeAggregate('ACTIVE', 2),
    )

    const outcome = await adapter.freezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 2,
      reasonCode: 'FRAUD_SUSPECTED',
      notes: 'Escalated',
      actorId: ACTOR_ID,
      actorRole: Role.ADMIN_AUDITOR,
      requestId: 'req_freeze_01',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })

    expect(outcome.transition).toEqual({
      accountId: ACCOUNT_ID,
      accountNumber: '1000000001',
      previousStatus: 'ACTIVE',
      accountStatus: 'FROZEN',
      reasonCode: 'FRAUD_SUSPECTED',
      version: 3,
      sessionsRevoked: true,
      actorId: ACTOR_ID,
      updatedAt: NOW.toISOString(),
    })
    expect(outcome.revokedJtis).toEqual(['jti-1'])
    expect(accountRepository.updateStatusAndVersion).toHaveBeenCalledTimes(1)
    expect(sessionRevocationPort.revokeSessionsInTx).toHaveBeenCalledWith(TX, OWNER_ID)
    // The owner's login is frozen in the same transaction (#126, UC-01 1a).
    expect(sessionRevocationPort.freezeUserInTx).toHaveBeenCalledWith(TX, OWNER_ID, NOW)
    expect(outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        eventType: 'account.frozen',
        data: expect.objectContaining({ ownerAuthStatus: 'FROZEN' }),
      }),
    ])
  })

  it('keeps the owner FROZEN on unfreeze while another of their accounts is still frozen (#126)', async () => {
    const { adapter, accountRepository, sessionRevocationPort, outboxWriter } = createHarness(
      makeAggregate('FROZEN', 3),
      1,
    )

    await adapter.unfreezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 3,
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-11',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_unfreeze_02',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })

    expect(sessionRevocationPort.releaseUserFreezeInTx).toHaveBeenCalledWith(
      TX,
      OWNER_ID,
      NOW,
      expect.any(Function),
    )
    expect(accountRepository.countFrozenByUserId).toHaveBeenCalledWith(TX, OWNER_ID)
    expect(outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        eventType: 'account.unfrozen',
        data: expect.objectContaining({ ownerAuthStatus: 'FROZEN' }),
      }),
    ])
  })

  it('unfreezes a FROZEN account with compliance reference and dualLogged outbox payload', async () => {
    const { adapter, outboxWriter } = createHarness(makeAggregate('FROZEN', 3))

    const outcome = await adapter.unfreezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 3,
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-10',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_unfreeze_01',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })

    expect(outcome.transition.accountStatus).toBe('ACTIVE')
    expect(outcome.transition.version).toBe(4)
    expect(outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        eventType: 'account.unfrozen',
        data: expect.objectContaining({
          complianceReference: 'COMP-2026-10',
          dualLogged: true,
          // No other frozen account: the owner can sign in again (#126).
          ownerAuthStatus: 'ACTIVE',
        }),
      }),
    ])
  })

  it('rejects missing accounts (404), invalid states (409), and stale versions (412)', async () => {
    await expect(
      createHarness(null).adapter.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 1,
        reasonCode: 'FRAUD',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_1',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_NOT_FOUND })

    await expect(
      createHarness(makeAggregate('FROZEN', 2)).adapter.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_2',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID })

    await expect(
      createHarness(makeAggregate('ACTIVE', 2)).adapter.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 1,
        reasonCode: 'FRAUD',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_3',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_PRECONDITION_FAILED })

    await expect(
      createHarness(null).adapter.unfreezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 1,
        reasonCode: 'CLEAR',
        complianceReference: 'COMP-1',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_4',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_NOT_FOUND })

    await expect(
      createHarness(makeAggregate('ACTIVE', 2)).adapter.unfreezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'CLEAR',
        complianceReference: 'COMP-1',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_5',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID })

    await expect(
      createHarness(makeAggregate('FROZEN', 3)).adapter.unfreezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'CLEAR',
        complianceReference: 'COMP-1',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_6',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_PRECONDITION_FAILED })

    // Stale version on already-FROZEN freeze and already-ACTIVE unfreeze -> 412 before 409 (RFC 9110 §13.2.2)
    await expect(
      createHarness(makeAggregate('FROZEN', 3)).adapter.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_7',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_PRECONDITION_FAILED })

    await expect(
      createHarness(makeAggregate('ACTIVE', 4)).adapter.unfreezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 3,
        reasonCode: 'CLEAR',
        complianceReference: 'COMP-1',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_8',
        eventId: EVENT_ID,
        occurredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_PRECONDITION_FAILED })
  })

  it('looks up accounts by exact accountNumber or userId and always appends a UUID-safe outbox audit event', async () => {
    const byNumber = createHarness(makeAggregate('ACTIVE', 5))
    const found = await byNumber.adapter.lookupAccountsForGovernance({
      accountNumber: 'SIGMA-000001',
      actorId: ACTOR_ID,
      actorRole: Role.ADMIN_AUDITOR,
      requestId: 'req_lookup_1',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })

    expect(found.total).toBe(1)
    expect(found.data[0]?.version).toBe(5)
    expect(found.data[0]?.overdraftLimit).toBe('100.0000')
    expect(byNumber.outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        eventType: 'admin.account_lookup',
        aggregateId: ACCOUNT_ID,
        audit: expect.objectContaining({
          actorId: ACTOR_ID,
          accountId: ACCOUNT_ID,
          resourceId: ACCOUNT_ID,
          action: 'admin.account_lookup',
          outcome: 'SUCCESS',
        }),
        data: expect.objectContaining({
          filterType: 'accountNumber',
          filterValue: 'SIGMA-000001',
          matchCount: 1,
        }),
      }),
    ])

    const byUser = createHarness(makeAggregate('ACTIVE', 2))
    const byUserResult = await byUser.adapter.lookupAccountsForGovernance({
      userId: OWNER_ID,
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_lookup_user',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })
    expect(byUserResult.total).toBe(1)
    expect(byUserResult.data[0]?.accountId).toBe(ACCOUNT_ID)

    const miss = createHarness(null)
    const empty = await miss.adapter.lookupAccountsForGovernance({
      accountNumber: 'SIGMA-999999',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_lookup_2',
      eventId: EVENT_ID,
      occurredAt: NOW,
    })

    expect(empty).toEqual({ object: 'list', data: [], total: 0 })
    expect(miss.outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        aggregateId: ACTOR_ID,
        audit: expect.objectContaining({
          accountId: null,
          resourceId: null,
        }),
        data: expect.objectContaining({
          filterType: 'accountNumber',
          filterValue: 'SIGMA-999999',
          matchCount: 0,
        }),
      }),
    ])
  })
})
