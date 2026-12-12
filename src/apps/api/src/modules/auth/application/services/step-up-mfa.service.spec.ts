import { createMock } from '@golevelup/ts-vitest'
import { beforeEach, describe, expect, it } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { StepUpMfaService } from '@/modules/auth/application/services/step-up-mfa.service.js'
import { UserAuthStatus } from '@/modules/auth/domain/auth.constants.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type {
  AuthRepositoryPort,
  AuthUserRecord,
} from '@/modules/auth/application/ports/auth-repository.port.js'
import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { NotificationDispatcherPort } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { AuthenticatedPrincipalContext } from '@/modules/auth/application/services/auth.service.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-12T00:00:00.000Z')

function makePrincipal(
  role: AuthenticatedPrincipalContext['role'] = Role.CUSTOMER,
): AuthenticatedPrincipalContext {
  return {
    userId: USER_ID,
    role,
    jti: 'jti-1',
    sessionIssuedAt: NOW.toISOString(),
    sessionIdleExpiresAt: new Date(NOW.getTime() + 900_000).toISOString(),
    sessionAbsoluteExpiresAt: new Date(NOW.getTime() + 28_800_000).toISOString(),
  }
}

function makeUser(overrides: Partial<AuthUserRecord> = {}): AuthUserRecord {
  return {
    userId: USER_ID,
    email: 'alice@sigma.local',
    fullName: 'Alice Carter',
    phoneNumber: 'v1:phone',
    passwordHash: '$2b$12$hash',
    role: Role.CUSTOMER,
    authStatus: UserAuthStatus.ACTIVE,
    mfaEnabled: true,
    kycVerified: true,
    kycIdEncrypted: null,
    failedLoginCount: 0,
    firstFailedLoginAt: null,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    failedRecoveryCount: 0,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

describe('step-up mfa service (SR-1.5, SR-3.4, SR-4.4, ADR 0013)', () => {
  let unitOfWork: DeepMocked<AuthUnitOfWorkPort>
  let repository: DeepMocked<AuthRepositoryPort>
  let ephemeralStore: DeepMocked<AuthEphemeralStorePort>
  let totp: DeepMocked<TotpPort>
  let fieldCrypto: DeepMocked<FieldCryptoPort>
  let notifications: DeepMocked<NotificationDispatcherPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let service: StepUpMfaService

  beforeEach(() => {
    unitOfWork = createMock<AuthUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))

    repository = createMock<AuthRepositoryPort>()
    repository.findUserById.mockResolvedValue(makeUser())
    repository.findUserByIdForUpdate.mockResolvedValue(makeUser())
    repository.findActiveTotpFactor.mockResolvedValue({
      mfaFactorId: 'fac-1',
      userId: USER_ID,
      factorType: 'TOTP',
      mfaSecretEncrypted: 'v1:sec',
      isActive: true,
      verifiedAt: NOW,
      createdAt: NOW,
    })
    repository.updateUserAuthState.mockResolvedValue(undefined)
    repository.revokeAllSessionsForUser.mockResolvedValue(['jti-1'])

    ephemeralStore = createMock<AuthEphemeralStorePort>()
    ephemeralStore.claimTotpStep.mockResolvedValue(true)
    ephemeralStore.setStepUpProof.mockResolvedValue(undefined)
    ephemeralStore.verifyAndConsumeStepUpProof.mockResolvedValue(true)
    ephemeralStore.revokeAllUserSessions.mockResolvedValue(1)

    totp = createMock<TotpPort>()
    totp.verifyCode.mockReturnValue({ valid: true, matchedStep: 42 })

    fieldCrypto = createMock<FieldCryptoPort>()
    fieldCrypto.decrypt.mockReturnValue('BASE32SECRET')
    fieldCrypto.canonicalStepUpPayloadHash.mockReturnValue('payload-hash')
    fieldCrypto.generateRandomHex.mockReturnValue('a'.repeat(48))
    fieldCrypto.sha256Hex.mockReturnValue('token-hash')

    notifications = createMock<NotificationDispatcherPort>()
    notifications.dispatchLockoutNotice.mockResolvedValue(undefined)

    outboxWriter = createMock<OutboxWriterPort>()
    outboxWriter.append.mockResolvedValue(undefined)

    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(NOW)

    idGenerator = createMock<IdGeneratorPort>()
    idGenerator.nextId.mockReturnValue('evt-1')

    service = new StepUpMfaService(
      unitOfWork,
      repository,
      ephemeralStore,
      totp,
      fieldCrypto,
      notifications,
      outboxWriter,
      clock,
      idGenerator,
    )
  })

  it('issues a 5-minute single-use step-up proof for TRANSFER', async () => {
    const issued = await service.requestStepUp(makePrincipal(Role.CUSTOMER), {
      totpCode: '123456',
      payload: {
        action: 'TRANSFER',
        fromAccountId: 'acc-1',
        toAccountId: 'acc-2',
        amount: '3000.00',
      },
      requestId: 'req_stp_1',
    })

    expect(issued).toEqual({
      stepUpToken: `stp_${'a'.repeat(48)}`,
      action: 'TRANSFER',
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
    expect(ephemeralStore.setStepUpProof).toHaveBeenCalledWith(
      'token-hash',
      expect.objectContaining({
        userId: USER_ID,
        action: 'TRANSFER',
        payloadHash: 'payload-hash',
      }),
      300,
    )
  })

  it('issues a step-up proof for TRANSFER bound to toAccountNumber', async () => {
    const issued = await service.requestStepUp(makePrincipal(Role.CUSTOMER), {
      totpCode: '123456',
      payload: {
        action: 'TRANSFER',
        fromAccountId: 'acc-1',
        toAccountNumber: 'SIGMA-000002',
        amount: '3000.00',
      },
      requestId: 'req_stp_num_1',
    })

    expect(issued.action).toBe('TRANSFER')
    expect(fieldCrypto.canonicalStepUpPayloadHash).toHaveBeenCalledWith({
      action: 'TRANSFER',
      fromAccountId: 'acc-1',
      toAccountNumber: 'SIGMA-000002',
      amount: '3000.00',
    })
  })

  it('forbids CUSTOMER from requesting ACCOUNT_FREEZE or ACCOUNT_UNLOCK step-up proofs', async () => {
    await expect(
      service.requestStepUp(makePrincipal(Role.CUSTOMER), {
        totpCode: '123456',
        payload: {
          action: 'ACCOUNT_UNLOCK',
          userId: '22222222-2222-4222-8222-222222222222',
          reasonCode: 'KYC_OK',
        },
        requestId: 'req_role',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_ROLE }))

    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.FORBIDDEN_ROLE }),
      ]),
    )
  })

  it('forbids CUSTOMER from requesting an MFA_RECOVERY_REFERENCE step-up proof (#125)', async () => {
    await expect(
      service.requestStepUp(makePrincipal(Role.CUSTOMER), {
        totpCode: '123456',
        payload: {
          action: 'MFA_RECOVERY_REFERENCE',
          userId: '22222222-2222-4222-8222-222222222222',
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
        },
        requestId: 'req_role_ref',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_ROLE }))
  })

  it('shares the 3-in-5m lockout counter on invalid TOTP and revokes sessions upon lockout', async () => {
    const userAt2 = makeUser({ failedLoginCount: 2, firstFailedLoginAt: NOW })
    repository.findUserById.mockResolvedValue(userAt2)
    repository.findUserByIdForUpdate.mockResolvedValue(userAt2)
    totp.verifyCode.mockReturnValue({ valid: false, matchedStep: null })

    await expect(
      service.requestStepUp(makePrincipal(Role.CUSTOMER), {
        totpCode: '000000',
        payload: {
          action: 'TRANSFER',
          fromAccountId: 'acc-1',
          toAccountId: 'acc-2',
          amount: '3000.00',
        },
        requestId: 'req_stp_lock',
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: ErrorCode.ERR_ACCOUNT_LOCKED,
        retryAfterSeconds: 900,
      }),
    )

    expect(repository.revokeAllSessionsForUser).toHaveBeenCalledWith(TX, USER_ID, NOW)
    expect(ephemeralStore.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID, ['jti-1'])
    expect(notifications.dispatchLockoutNotice).toHaveBeenCalled()
  })

  it('verifies and consumes valid proofs and rejects missing or mismatched proofs', async () => {
    await expect(
      service.verifyAndConsume({
        userId: USER_ID,
        role: Role.CUSTOMER,
        payload: {
          action: 'TRANSFER',
          fromAccountId: 'acc-1',
          toAccountId: 'acc-2',
          amount: '3000.00',
        },
        token: 'stp_ok',
        requestId: 'req_consume',
      }),
    ).resolves.toBeUndefined()

    await expect(
      service.verifyAndConsume({
        userId: USER_ID,
        role: Role.CUSTOMER,
        payload: {
          action: 'TRANSFER',
          fromAccountId: 'acc-1',
          toAccountId: 'acc-2',
          amount: '3000.00',
        },
        token: undefined,
        requestId: 'req_missing',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

    ephemeralStore.verifyAndConsumeStepUpProof.mockResolvedValue(false)
    await expect(
      service.verifyAndConsume({
        userId: USER_ID,
        role: Role.CUSTOMER,
        payload: {
          action: 'TRANSFER',
          fromAccountId: 'acc-1',
          toAccountId: 'acc-2',
          amount: '3000.00',
        },
        token: 'stp_bad',
        requestId: 'req_bad',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))
  })

  it('rejects missing, frozen, locked users and non-lockout invalid TOTP attempts', async () => {
    const transferPayload = {
      action: 'TRANSFER' as const,
      fromAccountId: 'acc-1',
      toAccountId: 'acc-2',
      amount: '3000.00',
    }

    repository.findUserById.mockResolvedValueOnce(null)
    await expect(
      service.requestStepUp(makePrincipal(), {
        totpCode: '123456',
        payload: transferPayload,
        requestId: 'req_missing_u',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }))

    repository.findUserById.mockResolvedValueOnce(makeUser({ authStatus: UserAuthStatus.FROZEN }))
    await expect(
      service.requestStepUp(makePrincipal(), {
        totpCode: '123456',
        payload: transferPayload,
        requestId: 'req_frozen_u',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    repository.findUserById.mockResolvedValueOnce(
      makeUser({
        authStatus: UserAuthStatus.LOCKED,
        lockedUntil: new Date(NOW.getTime() + 60_000),
      }),
    )
    await expect(
      service.requestStepUp(makePrincipal(), {
        totpCode: '123456',
        payload: transferPayload,
        requestId: 'req_locked_u',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_LOCKED }))

    ephemeralStore.claimTotpStep.mockResolvedValueOnce(false)
    await expect(
      service.requestStepUp(makePrincipal(), {
        totpCode: '123456',
        payload: transferPayload,
        requestId: 'req_replay_u',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))
  })
})
