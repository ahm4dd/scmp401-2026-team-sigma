import { createMock } from '@golevelup/ts-vitest'
import { beforeEach, describe, expect, it } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { AuthRecoveryService } from '@/modules/auth/application/services/auth-recovery.service.js'
import {
  MFA_RECOVERY_DAILY_OUTBOUND_CAP,
  RECOVERY_PURPOSE,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type {
  AuthRecoveryTokenRecord,
  AuthRepositoryPort,
  AuthUserRecord,
} from '@/modules/auth/application/ports/auth-repository.port.js'
import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { NotificationDispatcherPort } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { AuthenticatedPrincipalContext } from '@/modules/auth/application/services/auth.service.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const USER_ID = '11111111-1111-4111-8111-111111111111'
const STAFF_ID = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-12-12T00:00:00.000Z')

function makeUser(overrides: Partial<AuthUserRecord> = {}): AuthUserRecord {
  return {
    userId: USER_ID,
    email: 'alice@sigma.local',
    fullName: 'Alice Carter',
    phoneNumber: 'v1:phone',
    passwordHash: '$2b$12$currenthash',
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

function makeToken(overrides: Partial<AuthRecoveryTokenRecord> = {}): AuthRecoveryTokenRecord {
  return {
    recoveryTokenId: 'tok-1',
    userId: USER_ID,
    resetTokenHash: 'sha256-token',
    purpose: RECOVERY_PURPOSE.PASSWORD_RESET,
    failedAttempts: 0,
    expiresAt: new Date(NOW.getTime() + 900_000),
    usedAt: null,
    createdAt: NOW,
    ...overrides,
  }
}

function makeStaffActor(
  role: AuthenticatedPrincipalContext['role'] = Role.BANK_STAFF,
): AuthenticatedPrincipalContext {
  return {
    userId: STAFF_ID,
    role,
    jti: 'jti-staff',
    sessionIssuedAt: NOW.toISOString(),
    sessionIdleExpiresAt: new Date(NOW.getTime() + 900_000).toISOString(),
    sessionAbsoluteExpiresAt: new Date(NOW.getTime() + 28_800_000).toISOString(),
  }
}

describe('auth recovery service (SR-1.3, SR-1.4, SR-1.5, UC-08)', () => {
  let unitOfWork: DeepMocked<AuthUnitOfWorkPort>
  let repository: DeepMocked<AuthRepositoryPort>
  let ephemeralStore: DeepMocked<AuthEphemeralStorePort>
  let passwordHasher: DeepMocked<PasswordHasherPort>
  let totp: DeepMocked<TotpPort>
  let fieldCrypto: DeepMocked<FieldCryptoPort>
  let notifications: DeepMocked<NotificationDispatcherPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let stepUpMfa: DeepMocked<StepUpMfaPort>
  let service: AuthRecoveryService

  beforeEach(() => {
    unitOfWork = createMock<AuthUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))

    repository = createMock<AuthRepositoryPort>()
    repository.findUserByEmail.mockResolvedValue(makeUser())
    repository.findUserById.mockResolvedValue(makeUser())
    repository.findUserByIdForUpdate.mockResolvedValue(makeUser())
    repository.createRecoveryToken.mockResolvedValue(makeToken())
    repository.findRecoveryTokenByHash.mockResolvedValue(makeToken())
    repository.findRecoveryTokenByHashForUpdate.mockResolvedValue(makeToken())
    repository.markRecoveryTokenUsed.mockResolvedValue(true)
    repository.incrementRecoveryTokenFailures.mockResolvedValue(1)
    repository.findActiveTotpFactor.mockResolvedValue({
      mfaFactorId: 'fac-1',
      userId: USER_ID,
      factorType: 'TOTP',
      mfaSecretEncrypted: 'v1:old-secret',
      isActive: true,
      verifiedAt: NOW,
      createdAt: NOW,
    })
    repository.replaceActiveTotpFactor.mockResolvedValue({
      mfaFactorId: 'fac-2',
      userId: USER_ID,
      factorType: 'TOTP',
      mfaSecretEncrypted: 'v1:new-secret',
      isActive: true,
      verifiedAt: NOW,
      createdAt: NOW,
    })
    repository.findRecentPasswordHashes.mockResolvedValue(['$2b$12$currenthash', '$2b$12$old1'])
    repository.insertPasswordHistory.mockResolvedValue(undefined)
    repository.updateUserAuthState.mockResolvedValue(undefined)
    repository.revokeAllSessionsForUser.mockResolvedValue(['jti-a', 'jti-b'])
    repository.findUnusedBackupCode.mockResolvedValue({
      backupCodeId: 'bc-1',
      userId: USER_ID,
      backupCodeHash: 'hmac-bc',
      usedAt: null,
      createdAt: NOW,
    })
    repository.findUnusedBackupCodeForUpdate.mockResolvedValue({
      backupCodeId: 'bc-1',
      userId: USER_ID,
      backupCodeHash: 'hmac-bc',
      usedAt: null,
      createdAt: NOW,
    })
    repository.markBackupCodeUsed.mockResolvedValue(true)

    ephemeralStore = createMock<AuthEphemeralStorePort>()
    ephemeralStore.claimTotpStep.mockResolvedValue(true)
    ephemeralStore.revokeAllUserSessions.mockResolvedValue(2)

    passwordHasher = createMock<PasswordHasherPort>()
    passwordHasher.compare.mockResolvedValue(false)
    passwordHasher.hash.mockResolvedValue('$2b$12$newhash')

    totp = createMock<TotpPort>()
    totp.generateSecret.mockReturnValue('NEWBASE32SECRET23456723456723456')
    totp.verifyCode.mockReturnValue({ valid: true, matchedStep: 77 })
    totp.buildProvisioningUri.mockImplementation(
      (secret, account) => `otpauth://totp/Team%20SIGMA:${account}?secret=${secret}`,
    )

    fieldCrypto = createMock<FieldCryptoPort>()
    fieldCrypto.generateRandomHex.mockReturnValue('f'.repeat(64))
    fieldCrypto.sha256Hex.mockImplementation((raw) => `sha256:${raw}`)
    fieldCrypto.decrypt.mockReturnValue('OLDBASE32SECRET')
    fieldCrypto.encrypt.mockReturnValue('v1:new-secret')
    fieldCrypto.hmacBackupCode.mockReturnValue('hmac-bc')

    notifications = createMock<NotificationDispatcherPort>()
    notifications.dispatchPasswordResetToken.mockResolvedValue(undefined)
    notifications.dispatchMfaRecoveryNotice.mockResolvedValue(undefined)

    outboxWriter = createMock<OutboxWriterPort>()
    outboxWriter.append.mockResolvedValue(undefined)

    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(NOW)

    idGenerator = createMock<IdGeneratorPort>()
    idGenerator.nextId.mockReturnValue('evt-1')

    stepUpMfa = createMock<StepUpMfaPort>()
    stepUpMfa.verifyAndConsume.mockResolvedValue(undefined)

    service = new AuthRecoveryService(
      unitOfWork,
      repository,
      ephemeralStore,
      passwordHasher,
      totp,
      fieldCrypto,
      notifications,
      outboxWriter,
      clock,
      idGenerator,
      stepUpMfa,
    )
  })

  it('returns uniform 202 acceptance for unknown and existing emails without leaking existence', async () => {
    repository.findUserByEmail.mockResolvedValueOnce(null)
    const unknownRes = await service.requestPasswordRecovery({
      email: 'nobody@sigma.local',
      requestId: 'req_u',
    })
    expect(unknownRes.accepted).toBe(true)
    expect(unknownRes.tokenTtlMinutes).toBe(15)
    expect(notifications.dispatchPasswordResetToken).not.toHaveBeenCalled()

    const knownRes = await service.requestPasswordRecovery({
      email: 'alice@sigma.local',
      requestId: 'req_k',
    })
    expect(knownRes).toEqual(unknownRes)
    expect(repository.createRecoveryToken).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ purpose: RECOVERY_PURPOSE.PASSWORD_RESET }),
    )
    expect(notifications.dispatchPasswordResetToken).toHaveBeenCalledWith(
      expect.objectContaining({ resetToken: 'f'.repeat(64) }),
    )
  })

  it('rejects password reuse across last 5 passwords and completes valid reset revoking all sessions', async () => {
    passwordHasher.compare.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'OldReusedPassword!2026',
        totpCode: '123456',
        requestId: 'req_reuse',
      }),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED }),
    )
    expect(repository.markRecoveryTokenUsed).not.toHaveBeenCalled()
    expect(ephemeralStore.claimTotpStep).not.toHaveBeenCalled()

    passwordHasher.compare.mockResolvedValue(false)
    const res = await service.confirmPasswordRecovery({
      resetToken: 'a'.repeat(64),
      newPassword: 'BrandNewPassword!2026',
      totpCode: '123456',
      requestId: 'req_reset_ok',
    })

    expect(res).toEqual({
      status: 'PASSWORD_RESET_COMPLETED',
      sessionsRevoked: true,
      completedAt: NOW.toISOString(),
    })
    expect(repository.insertPasswordHistory).toHaveBeenCalledWith(TX, USER_ID, '$2b$12$newhash')
    expect(ephemeralStore.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID, ['jti-a', 'jti-b'])
  })

  it('enforces > 3 failed recovery attempts and FROZEN check on confirmPasswordRecovery', async () => {
    repository.findRecoveryTokenByHash.mockResolvedValueOnce(null)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'invalid-token-0000000000000000000000000',
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        requestId: 'req_bad_tok',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    repository.findUserById.mockResolvedValueOnce(makeUser({ authStatus: UserAuthStatus.FROZEN }))
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        requestId: 'req_frozen',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    totp.verifyCode.mockReturnValue({ valid: false, matchedStep: null })
    repository.incrementRecoveryTokenFailures.mockResolvedValueOnce(3)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '000000',
        requestId: 'req_3fail',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))

    repository.incrementRecoveryTokenFailures.mockResolvedValueOnce(4)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '000000',
        requestId: 'req_4fail',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))
  })

  it('recovers MFA via BACKUP_CODE and STAFF_KYC_VERIFICATION with 24h $200/day cooldown', async () => {
    const backupRes = await service.recoverMfa({
      email: 'alice@sigma.local',
      recoveryMethod: 'BACKUP_CODE',
      backupCode: 'ALICE2026A',
      requestId: 'req_mfa_bc',
    })

    expect(backupRes).toEqual({
      status: 'MFA_RECOVERY_COMPLETED',
      sessionsRevoked: true,
      recoveryCooldownUntil: '2026-12-13T00:00:00.000Z',
      dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
      currency: 'USD',
      completedAt: NOW.toISOString(),
      totpProvisioningUri:
        'otpauth://totp/Team%20SIGMA:alice@sigma.local?secret=NEWBASE32SECRET23456723456723456',
    })
    // The URI carries the same secret that is encrypted and stored (#124).
    expect(totp.buildProvisioningUri).toHaveBeenCalledWith(
      'NEWBASE32SECRET23456723456723456',
      'alice@sigma.local',
    )
    expect(fieldCrypto.encrypt).toHaveBeenCalledWith('NEWBASE32SECRET23456723456723456')
    expect(repository.replaceActiveTotpFactor).toHaveBeenCalledWith(
      TX,
      USER_ID,
      'v1:new-secret',
      NOW,
    )
    expect(ephemeralStore.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID, ['jti-a', 'jti-b'])

    repository.findRecoveryTokenByHashForUpdate.mockResolvedValueOnce(
      makeToken({ purpose: RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY }),
    )
    const kycRes = await service.recoverMfa({
      email: 'alice@sigma.local',
      recoveryMethod: 'STAFF_KYC_VERIFICATION',
      staffVerificationReference: 'KYC-CLR-2026-00419',
      requestId: 'req_mfa_kyc',
    })
    expect(kycRes.status).toBe('MFA_RECOVERY_COMPLETED')

    repository.findUnusedBackupCodeForUpdate.mockResolvedValueOnce(null)
    await expect(
      service.recoverMfa({
        email: 'alice@sigma.local',
        recoveryMethod: 'BACKUP_CODE',
        backupCode: 'WRONGBACKU',
        requestId: 'req_mfa_bad',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))
  })

  const eventTypesAfterMfaFailure = async (failedRecoveryCount: number) => {
    outboxWriter.append.mockClear()
    repository.findUserByEmail.mockResolvedValueOnce(makeUser({ failedRecoveryCount }))
    repository.findUserByIdForUpdate.mockResolvedValueOnce(makeUser({ failedRecoveryCount }))
    repository.findUnusedBackupCodeForUpdate.mockResolvedValueOnce(null)
    await expect(
      service.recoverMfa({
        email: 'alice@sigma.local',
        recoveryMethod: 'BACKUP_CODE',
        backupCode: 'WRONGBACKU',
        requestId: 'req_mfa_limit',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))
    const messages = outboxWriter.append.mock.calls.flatMap(([, batch]) => batch)
    return messages.map((message) => message.eventType)
  }

  it('audits MFA recovery failures 1-3 as failed and the 4th (more than 3) as limit exceeded (UC-08 2a)', async () => {
    expect(await eventTypesAfterMfaFailure(2)).toEqual([AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_FAILED])
    expect(await eventTypesAfterMfaFailure(3)).toEqual([
      AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED,
    ])
  })

  it('issues staff KYC reference and unlocks LOCKED accounts with step-up MFA, rejecting FROZEN', async () => {
    const issued = await service.issueStaffKycRecoveryReference(makeStaffActor(Role.BANK_STAFF), {
      userId: USER_ID,
      reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      complianceNote: 'Passport checked at desk 4',
      stepUpToken: 'stp_ref',
      requestId: 'req_kyc_ref',
    })
    expect(issued).toEqual({
      userId: USER_ID,
      staffVerificationReference: expect.stringMatching(/^KYC-CLR-[0-9A-F]+$/u),
      issuedBy: STAFF_ID,
      reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      expiresAt: new Date(NOW.getTime() + 900_000).toISOString(),
    })
    // The proof is bound to the target user and reason (#125, ADR 0013 step-up control).
    expect(stepUpMfa.verifyAndConsume).toHaveBeenCalledWith({
      userId: STAFF_ID,
      role: Role.BANK_STAFF,
      payload: {
        action: 'MFA_RECOVERY_REFERENCE',
        userId: USER_ID,
        reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      },
      token: 'stp_ref',
      requestId: 'req_kyc_ref',
    })
    expect(repository.createRecoveryToken).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        userId: USER_ID,
        purpose: RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY,
      }),
    )
    expect(outboxWriter.append).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        eventType: AUTH_OUTBOX_EVENT_TYPE.STAFF_KYC_REFERENCE_ISSUED,
        audit: expect.objectContaining({
          actorId: STAFF_ID,
          outcome: 'SUCCESS',
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
        }),
        data: { complianceNote: 'Passport checked at desk 4' },
      }),
    ])
    // The reference itself is a bearer secret: never in the audit payload.
    expect(JSON.stringify(outboxWriter.append.mock.calls)).not.toContain(
      issued.staffVerificationReference,
    )

    const lockedTarget = makeUser({ authStatus: UserAuthStatus.LOCKED, failedLoginCount: 3 })
    repository.findUserByIdForUpdate.mockResolvedValueOnce(lockedTarget)

    const unlocked = await service.unlockUserAccount(makeStaffActor(Role.ADMIN_AUDITOR), {
      userId: USER_ID,
      reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      complianceNote: 'Ticket #8841',
      stepUpToken: 'stp_valid',
      requestId: 'req_unlock',
    })
    expect(unlocked).toEqual({
      userId: USER_ID,
      authStatus: UserAuthStatus.ACTIVE,
      unlockedBy: STAFF_ID,
      reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      unlockedAt: NOW.toISOString(),
    })
    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_UNLOCKED }),
      ]),
    )

    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    await expect(
      service.unlockUserAccount(makeStaffActor(Role.BANK_STAFF), {
        userId: USER_ID,
        reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        stepUpToken: 'stp_valid',
        requestId: 'req_unlock_frozen',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))
  })

  it('covers backup-code password confirm, exceeded recovery limits, and staff RBAC/not-found guards', async () => {
    // Password confirm via backupCode
    const confirmBackup = await service.confirmPasswordRecovery({
      resetToken: 'a'.repeat(64),
      newPassword: 'BrandNewPassword!2026',
      backupCode: 'ALICE2026A',
      requestId: 'req_pw_bc',
    })
    expect(confirmBackup.status).toBe('PASSWORD_RESET_COMPLETED')
    expect(repository.markBackupCodeUsed).toHaveBeenCalledWith(TX, 'bc-1', NOW)

    // Invalid backup code on password confirm
    repository.findUnusedBackupCode.mockResolvedValueOnce(null)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        backupCode: 'BADCODE123',
        requestId: 'req_pw_bc_bad',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    // Unusable expired token on password confirm
    repository.findRecoveryTokenByHash.mockResolvedValueOnce(
      makeToken({ expiresAt: new Date(NOW.getTime() - 1000) }),
    )
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        requestId: 'req_pw_exp',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    // Exceeded user recovery limit
    repository.findUserById.mockResolvedValueOnce(makeUser({ failedRecoveryCount: 4 }))
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        requestId: 'req_pw_limit',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    // recoverMfa unknown email & FROZEN
    repository.findUserByEmail.mockResolvedValueOnce(null)
    await expect(
      service.recoverMfa({
        email: 'missing@sigma.local',
        recoveryMethod: 'BACKUP_CODE',
        backupCode: 'ALICE2026A',
        requestId: 'req_mfa_miss',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    repository.findUserByEmail.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    await expect(
      service.recoverMfa({
        email: 'alice@sigma.local',
        recoveryMethod: 'BACKUP_CODE',
        backupCode: 'ALICE2026A',
        requestId: 'req_mfa_frozen',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    // issueStaffKycRecoveryReference & unlockUserAccount guards
    const referenceCommand = {
      userId: USER_ID,
      reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      stepUpToken: 'stp_ref',
      requestId: 'req_guard',
    }
    await expect(
      service.issueStaffKycRecoveryReference(makeStaffActor(Role.CUSTOMER), referenceCommand),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_ROLE }))

    // A staff member cannot issue a recovery reference for their own login (four-eyes).
    stepUpMfa.verifyAndConsume.mockClear()
    await expect(
      service.issueStaffKycRecoveryReference(makeStaffActor(Role.BANK_STAFF), {
        ...referenceCommand,
        userId: STAFF_ID,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))
    expect(stepUpMfa.verifyAndConsume).not.toHaveBeenCalled()

    // Without a valid step-up proof nothing is created.
    repository.createRecoveryToken.mockClear()
    stepUpMfa.verifyAndConsume.mockRejectedValueOnce(
      new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED),
    )
    await expect(
      service.issueStaffKycRecoveryReference(makeStaffActor(Role.ADMIN_AUDITOR), referenceCommand),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))
    expect(repository.createRecoveryToken).not.toHaveBeenCalled()

    repository.findUserById.mockResolvedValueOnce(null)
    await expect(
      service.issueStaffKycRecoveryReference(makeStaffActor(Role.BANK_STAFF), referenceCommand),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

    await expect(
      service.unlockUserAccount(makeStaffActor(Role.CUSTOMER), {
        userId: USER_ID,
        reasonCode: 'KYC_OK',
        stepUpToken: 'stp_1',
        requestId: 'req_c2',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_ROLE }))

    repository.findUserByIdForUpdate.mockResolvedValueOnce(null)
    await expect(
      service.unlockUserAccount(makeStaffActor(Role.BANK_STAFF), {
        userId: USER_ID,
        reasonCode: 'KYC_OK',
        stepUpToken: 'stp_1',
        requestId: 'req_nf2',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
  })

  it('rejects omitted or dual secondary factors and handles TOTP replay claim failure', async () => {
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        requestId: 'req_missing_factor',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        backupCode: 'ALICE2026A',
        requestId: 'req_dual_factor',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }))

    ephemeralStore.claimTotpStep.mockResolvedValueOnce(false)
    await expect(
      service.confirmPasswordRecovery({
        resetToken: 'a'.repeat(64),
        newPassword: 'BrandNewPassword!2026',
        totpCode: '123456',
        requestId: 'req_totp_replay_race',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))
    expect(repository.markRecoveryTokenUsed).not.toHaveBeenCalled()
  })
})
