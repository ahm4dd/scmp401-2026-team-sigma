import { describe, expect, it, vi } from 'vitest'

import { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AccountGovernancePort } from '@/modules/accounts/application/ports/account-governance.port.js'
import type { SessionRevocationPort } from '@/modules/auth/application/ports/session-revocation.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const OWNER_ID = '22222222-2222-4222-8222-222222222222'
const ACTOR_ID = '33333333-3333-4333-8333-333333333333'

function createGovernanceHarness(
  overrides: {
    readonly governancePort?: Partial<AccountGovernancePort>
    readonly stepUpPort?: Partial<StepUpMfaPort>
    readonly revocationPort?: Partial<SessionRevocationPort>
  } = {},
) {
  const accountGovernancePort = {
    getAccountGovernanceSnapshot: vi.fn().mockResolvedValue({
      accountId: ACCOUNT_ID,
      accountNumber: '1000000001',
      userId: OWNER_ID,
      status: 'ACTIVE',
      version: 2,
    }),
    freezeAccount: vi.fn().mockResolvedValue({
      transition: {
        accountId: ACCOUNT_ID,
        accountNumber: '1000000001',
        previousStatus: 'ACTIVE',
        accountStatus: 'FROZEN',
        reasonCode: 'FRAUD_SUSPECTED',
        version: 3,
        sessionsRevoked: true,
        actorId: ACTOR_ID,
        updatedAt: '2026-12-12T10:00:00.000Z',
      },
      ownerUserId: OWNER_ID,
      revokedJtis: ['jti-1', 'jti-2'],
    }),
    unfreezeAccount: vi.fn().mockResolvedValue({
      transition: {
        accountId: ACCOUNT_ID,
        accountNumber: '1000000001',
        previousStatus: 'FROZEN',
        accountStatus: 'ACTIVE',
        reasonCode: 'COMPLIANCE_CLEARED',
        version: 4,
        sessionsRevoked: true,
        actorId: ACTOR_ID,
        updatedAt: '2026-12-12T11:00:00.000Z',
      },
      ownerUserId: OWNER_ID,
      revokedJtis: [],
    }),
    ...overrides.governancePort,
  } as unknown as AccountGovernancePort

  const stepUpPort = {
    verifyAndConsume: vi.fn().mockResolvedValue(undefined),
    ...overrides.stepUpPort,
  } as unknown as StepUpMfaPort

  const revocationPort = {
    revokeAllUserSessions: vi.fn().mockResolvedValue(0),
    revokeSessionsInTx: vi.fn().mockResolvedValue([]),
    evictRevokedSessionsFromCache: vi.fn().mockResolvedValue(2),
    ...overrides.revocationPort,
  } as unknown as SessionRevocationPort

  const clock = { now: () => new Date('2026-12-12T10:00:00.000Z') }
  const idGenerator = { nextId: () => '44444444-4444-4444-8444-444444444444' }

  const service = new AdminGovernanceService(
    accountGovernancePort,
    stepUpPort,
    revocationPort,
    clock,
    idGenerator,
  )

  return { service, accountGovernancePort, stepUpPort, revocationPort }
}

describe('admin governance service (SR-1.5, SR-4.4, ADR 0013)', () => {
  it('checks ETag version before consuming X-Step-Up-Token on freeze', async () => {
    const { service, stepUpPort, accountGovernancePort } = createGovernanceHarness()

    await expect(
      service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 1,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: 'step_up_123',
        actorId: ACTOR_ID,
        actorRole: Role.ADMIN_AUDITOR,
        requestId: 'req_freeze_stale',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_PRECONDITION_FAILED }))

    expect(stepUpPort.verifyAndConsume).not.toHaveBeenCalled()
    expect(accountGovernancePort.freezeAccount).not.toHaveBeenCalled()
  })

  it('verifies step-up MFA, commits freeze, and evicts revoked JTIs strictly post-commit', async () => {
    const callOrder: string[] = []
    const { service } = createGovernanceHarness({
      stepUpPort: {
        verifyAndConsume: vi.fn(async () => {
          callOrder.push('verifyStepUp')
        }),
      },
      governancePort: {
        freezeAccount: vi.fn(async () => {
          callOrder.push('freezeCommit')
          return {
            transition: {
              accountId: ACCOUNT_ID,
              accountNumber: '1000000001',
              previousStatus: 'ACTIVE' as const,
              accountStatus: 'FROZEN' as const,
              reasonCode: 'FRAUD_SUSPECTED',
              version: 3,
              sessionsRevoked: true as const,
              actorId: ACTOR_ID,
              updatedAt: '2026-12-12T10:00:00.000Z',
            },
            ownerUserId: OWNER_ID,
            revokedJtis: ['jti-a'],
          }
        }),
      },
      revocationPort: {
        evictRevokedSessionsFromCache: vi.fn(async () => {
          callOrder.push('evictRedis')
          return 1
        }),
      },
    })

    const result = await service.freezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 2,
      reasonCode: 'FRAUD_SUSPECTED',
      notes: 'Velocity alert',
      stepUpToken: 'step_up_valid',
      actorId: ACTOR_ID,
      actorRole: Role.ADMIN_AUDITOR,
      requestId: 'req_freeze_ok',
    })

    expect(result.accountStatus).toBe('FROZEN')
    expect(result.version).toBe(3)
    expect(callOrder).toEqual(['verifyStepUp', 'freezeCommit', 'evictRedis'])
  })

  it('rejects missing or blank X-Step-Up-Token BEFORE querying account snapshot and propagates verifyAndConsume failures', async () => {
    const missingHarness = createGovernanceHarness()

    await expect(
      missingHarness.service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: undefined,
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_no_mfa',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    await expect(
      missingHarness.service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: '   ',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_blank_mfa',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    expect(missingHarness.accountGovernancePort.getAccountGovernanceSnapshot).not.toHaveBeenCalled()
    expect(missingHarness.stepUpPort.verifyAndConsume).not.toHaveBeenCalled()
    expect(missingHarness.accountGovernancePort.freezeAccount).not.toHaveBeenCalled()

    const invalidHarness = createGovernanceHarness({
      stepUpPort: {
        verifyAndConsume: vi
          .fn()
          .mockRejectedValue(new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)),
      },
    })

    await expect(
      invalidHarness.service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: 'invalid_token',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_bad_mfa',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    expect(invalidHarness.stepUpPort.verifyAndConsume).toHaveBeenCalledTimes(1)
    expect(invalidHarness.accountGovernancePort.freezeAccount).not.toHaveBeenCalled()
  })

  it('enforces 412 If-Match precedence before 409 status check when account is already FROZEN', async () => {
    const { service, stepUpPort } = createGovernanceHarness({
      governancePort: {
        getAccountGovernanceSnapshot: vi.fn().mockResolvedValue({
          accountId: ACCOUNT_ID,
          accountNumber: '1000000001',
          userId: OWNER_ID,
          status: 'FROZEN',
          version: 3,
        }),
      },
    })

    await expect(
      service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: 'step_up_1',
        actorId: ACTOR_ID,
        actorRole: Role.ADMIN_AUDITOR,
        requestId: 'req_stale_frozen',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_PRECONDITION_FAILED }))
    expect(stepUpPort.verifyAndConsume).not.toHaveBeenCalled()
  })

  it('unfreezes account with compliance reference and evicts stale session cache', async () => {
    const { service, revocationPort } = createGovernanceHarness()

    const result = await service.unfreezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 3,
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-01',
      approverNote: 'Verified ID',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_unfreeze_ok',
    })

    expect(result.previousStatus).toBe('FROZEN')
    expect(result.accountStatus).toBe('ACTIVE')
    expect(result.version).toBe(4)
    expect(revocationPort.evictRevokedSessionsFromCache).toHaveBeenCalledWith(OWNER_ID, [])
  })

  it('rejects 404 when account does not exist and 409 when account is not ACTIVE before consuming step-up token', async () => {
    const missingHarness = createGovernanceHarness({
      governancePort: {
        getAccountGovernanceSnapshot: vi.fn().mockResolvedValue(null),
      },
    })
    await expect(
      missingHarness.service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 1,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: 'step_up_1',
        actorId: ACTOR_ID,
        actorRole: Role.BANK_STAFF,
        requestId: 'req_404',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
    expect(missingHarness.stepUpPort.verifyAndConsume).not.toHaveBeenCalled()

    const alreadyFrozenHarness = createGovernanceHarness({
      governancePort: {
        getAccountGovernanceSnapshot: vi.fn().mockResolvedValue({
          accountId: ACCOUNT_ID,
          accountNumber: '1000000001',
          userId: OWNER_ID,
          status: 'FROZEN',
          version: 2,
        }),
      },
    })
    await expect(
      alreadyFrozenHarness.service.freezeAccount({
        accountId: ACCOUNT_ID,
        expectedVersion: 2,
        reasonCode: 'FRAUD_SUSPECTED',
        stepUpToken: 'step_up_1',
        actorId: ACTOR_ID,
        actorRole: Role.ADMIN_AUDITOR,
        requestId: 'req_409',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }))
    expect(alreadyFrozenHarness.stepUpPort.verifyAndConsume).not.toHaveBeenCalled()
  })

  it('freezes without optional notes and unfreezes without optional approverNote', async () => {
    const { service, accountGovernancePort } = createGovernanceHarness()

    await service.freezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 2,
      reasonCode: 'FRAUD_SUSPECTED',
      stepUpToken: 'step_up_ok',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_no_notes',
    })
    expect(accountGovernancePort.freezeAccount).toHaveBeenCalledWith(
      expect.not.objectContaining({ notes: expect.anything() }),
    )

    await service.unfreezeAccount({
      accountId: ACCOUNT_ID,
      expectedVersion: 3,
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-02',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_no_approver_note',
    })
    expect(accountGovernancePort.unfreezeAccount).toHaveBeenCalledWith(
      expect.not.objectContaining({ approverNote: expect.anything() }),
    )
  })

  it('delegates exact account lookup to AccountGovernancePort with event metadata', async () => {
    const lookupAccountsForGovernance = vi.fn().mockResolvedValue({
      object: 'list',
      data: [],
      total: 0,
    })
    const { service } = createGovernanceHarness({
      governancePort: { lookupAccountsForGovernance },
    })

    const res = await service.lookupAccounts({
      accountNumber: 'SIGMA-000001',
      actorId: ACTOR_ID,
      actorRole: Role.ADMIN_AUDITOR,
      requestId: 'req_lookup_svc',
    })

    expect(res).toEqual({ object: 'list', data: [], total: 0 })
    expect(lookupAccountsForGovernance).toHaveBeenCalledWith(
      expect.objectContaining({
        accountNumber: 'SIGMA-000001',
        actorId: ACTOR_ID,
        actorRole: Role.ADMIN_AUDITOR,
        requestId: 'req_lookup_svc',
      }),
    )
  })
})
