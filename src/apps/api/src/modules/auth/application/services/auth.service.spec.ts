import { createMock } from '@golevelup/ts-vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { AuthService } from '@/modules/auth/application/services/auth.service.js'
import {
  MFA_RECOVERY_DAILY_OUTBOUND_CAP,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type {
  AuthMfaFactorRecord,
  AuthRepositoryPort,
  AuthUserRecord,
} from '@/modules/auth/application/ports/auth-repository.port.js'
import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { JwtPort } from '@/modules/auth/application/ports/jwt.port.js'
import type { NotificationDispatcherPort } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { LoginLogWriterPort } from '@/modules/outbox/application/ports/login-log-writer.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const TX = Object.freeze({}) as TransactionContext
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-12T00:00:00.000Z')

function makeUser(overrides: Partial<AuthUserRecord> = {}): AuthUserRecord {
  return {
    userId: USER_ID,
    email: 'alice@sigma.local',
    fullName: 'Alice Carter',
    phoneNumber: 'v1:enc-phone',
    passwordHash: '$2b$12$hash',
    role: Role.CUSTOMER,
    authStatus: UserAuthStatus.ACTIVE,
    mfaEnabled: true,
    kycVerified: true,
    kycIdEncrypted: 'v1:enc-kyc',
    failedLoginCount: 0,
    firstFailedLoginAt: null,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    failedRecoveryCount: 0,
    version: 1,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }
}

function makeFactor(overrides: Partial<AuthMfaFactorRecord> = {}): AuthMfaFactorRecord {
  return {
    mfaFactorId: '22222222-2222-4222-8222-222222222222',
    userId: USER_ID,
    factorType: 'TOTP',
    mfaSecretEncrypted: 'v1:enc-secret',
    isActive: true,
    verifiedAt: new Date('2026-12-01T00:00:00.000Z'),
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }
}

describe('auth service (application layer)', () => {
  let unitOfWork: DeepMocked<AuthUnitOfWorkPort>
  let repository: DeepMocked<AuthRepositoryPort>
  let ephemeralStore: DeepMocked<AuthEphemeralStorePort>
  let passwordHasher: DeepMocked<PasswordHasherPort>
  let jwt: DeepMocked<JwtPort>
  let totp: DeepMocked<TotpPort>
  let fieldCrypto: DeepMocked<FieldCryptoPort>
  let notifications: DeepMocked<NotificationDispatcherPort>
  let outboxWriter: DeepMocked<OutboxWriterPort>
  let loginLogWriter: DeepMocked<LoginLogWriterPort>
  let clock: DeepMocked<ClockPort>
  let idGenerator: DeepMocked<IdGeneratorPort>
  let service: AuthService

  beforeEach(() => {
    unitOfWork = createMock<AuthUnitOfWorkPort>()
    unitOfWork.run.mockImplementation(async (work) => work(TX))

    repository = createMock<AuthRepositoryPort>()
    repository.updateUserAuthState.mockResolvedValue(undefined)
    repository.createSession.mockResolvedValue({
      sessionId: '33333333-3333-4333-8333-333333333333',
      userId: USER_ID,
      jti: 'jti-1',
      issuedAt: NOW,
      lastActiveAt: NOW,
      expiresAt: new Date(NOW.getTime() + 28_800_000),
      revokedAt: null,
    })
    repository.revokeSessionByJti.mockResolvedValue(undefined)
    repository.revokeAllSessionsForUser.mockResolvedValue(['jti-1', 'jti-2'])

    ephemeralStore = createMock<AuthEphemeralStorePort>()
    ephemeralStore.setSession.mockResolvedValue(undefined)
    ephemeralStore.refreshSessionTtl.mockResolvedValue(true)
    ephemeralStore.revokeSession.mockResolvedValue(undefined)
    ephemeralStore.revokeAllUserSessions.mockResolvedValue(2)
    ephemeralStore.setMfaChallenge.mockResolvedValue(undefined)
    ephemeralStore.deleteMfaChallenge.mockResolvedValue(undefined)
    ephemeralStore.claimTotpStep.mockResolvedValue(true)

    passwordHasher = createMock<PasswordHasherPort>()
    passwordHasher.compare.mockResolvedValue(true)
    passwordHasher.dummyCompare.mockResolvedValue(undefined)

    jwt = createMock<JwtPort>()
    jwt.sign.mockReturnValue('signed-jwt')

    totp = createMock<TotpPort>()
    totp.verifyCode.mockReturnValue({ valid: true, matchedStep: 12_345 })

    fieldCrypto = createMock<FieldCryptoPort>()
    fieldCrypto.decrypt.mockImplementation((cipher) =>
      cipher === 'v1:enc-phone' ? '+1-555-0101' : 'SIGMADEVALICETOTPSECRET234567234',
    )
    fieldCrypto.generateRandomHex.mockReturnValue('deadbeef'.repeat(6))
    fieldCrypto.sha256Hex.mockImplementation((raw) => `sha256:${raw}`)

    notifications = createMock<NotificationDispatcherPort>()
    notifications.dispatchLockoutNotice.mockResolvedValue(undefined)

    outboxWriter = createMock<OutboxWriterPort>()
    outboxWriter.append.mockResolvedValue(undefined)

    loginLogWriter = createMock<LoginLogWriterPort>()
    loginLogWriter.append.mockResolvedValue(undefined)

    clock = createMock<ClockPort>()
    clock.now.mockReturnValue(NOW)

    let idSeq = 0
    idGenerator = createMock<IdGeneratorPort>()
    idGenerator.nextId.mockImplementation(() => `id-${++idSeq}`)

    service = new AuthService(
      unitOfWork,
      repository,
      ephemeralStore,
      passwordHasher,
      jwt,
      totp,
      fieldCrypto,
      notifications,
      outboxWriter,
      loginLogWriter,
      clock,
      idGenerator,
    )
  })

  it('runs dummyCompare and writes failure telemetry for unknown emails', async () => {
    repository.findUserByEmail.mockResolvedValue(null)

    await expect(
      service.login({
        email: 'Unknown@Sigma.Local',
        password: 'wrong-password',
        requestId: 'req_1',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))

    expect(passwordHasher.dummyCompare).toHaveBeenCalledWith('wrong-password')
    expect(loginLogWriter.append).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        userId: null,
        emailAttempted: 'unknown@sigma.local',
        outcome: 'FAILURE',
      }),
    )
  })

  it('rejects FROZEN and actively LOCKED users before password comparison', async () => {
    repository.findUserByEmail.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'pw',
        requestId: 'req_frozen',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    repository.findUserByEmail.mockResolvedValueOnce(
      makeUser({
        authStatus: UserAuthStatus.LOCKED,
        lockedUntil: new Date(NOW.getTime() + 120_000),
      }),
    )
    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'pw',
        requestId: 'req_locked',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: ErrorCode.ERR_ACCOUNT_LOCKED,
        retryAfterSeconds: 120,
      }),
    )
    expect(passwordHasher.compare).not.toHaveBeenCalled()
  })

  it('completes 1-step login with inline TOTP and issues session + CSRF cookies', async () => {
    const user = makeUser()
    repository.findUserByEmail.mockResolvedValue(user)
    repository.findUserByIdForUpdate.mockResolvedValue(user)
    repository.findActiveTotpFactor.mockResolvedValue(makeFactor())

    const result = await service.login({
      email: 'alice@sigma.local',
      password: 'SigmaDev!Alice2026',
      totpCode: '123456',
      requestId: 'req_ok',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    })

    expect(result).toMatchObject({
      mfaRequired: false,
      jwtToken: 'signed-jwt',
      body: {
        user: { phoneNumber: '+1-555-0101' },
        sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
        sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
      },
    })
    expect(ephemeralStore.setSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, role: Role.CUSTOMER }),
      900,
    )
    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_SUCCEEDED }),
      ]),
    )
  })

  it('issues MFA challenge when totpCode is omitted and completes via verifyMfa', async () => {
    const expiredLockUser = makeUser({
      authStatus: UserAuthStatus.LOCKED,
      failedLoginCount: 3,
      lockedUntil: new Date(NOW.getTime() - 1000),
    })
    repository.findUserByEmail.mockResolvedValue(expiredLockUser)
    repository.findUserByIdForUpdate.mockResolvedValue(expiredLockUser)

    const challenge = await service.login({
      email: 'alice@sigma.local',
      password: 'SigmaDev!Alice2026',
      requestId: 'req_step1',
      ipAddress: '127.0.0.1',
      userAgent: null,
    })

    expect(challenge).toMatchObject({
      mfaRequired: true,
      body: {
        challengeToken: expect.stringMatching(/^mfa_chg_/u),
      },
    })
    expect(ephemeralStore.setMfaChallenge).toHaveBeenCalled()
    expect(repository.updateUserAuthState).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ authStatus: UserAuthStatus.ACTIVE, failedLoginCount: 0 }),
    )

    const activeUser = makeUser()
    ephemeralStore.getMfaChallenge.mockResolvedValue({
      userId: USER_ID,
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
    ephemeralStore.consumeMfaChallenge.mockResolvedValue({
      userId: USER_ID,
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
    repository.findUserById.mockResolvedValue(activeUser)
    repository.findUserByIdForUpdate.mockResolvedValue(activeUser)
    repository.findActiveTotpFactor.mockResolvedValue(makeFactor())

    const verified = await service.verifyMfa({
      challengeToken: 'mfa_chg_token',
      totpCode: '654321',
      requestId: 'req_step2',
      ipAddress: '127.0.0.1',
      userAgent: null,
    })

    expect(verified.jwtToken).toBe('signed-jwt')
    expect(verified.body.mfaRequired).toBe(false)
  })

  it('triggers 15-minute lockout and notification on 3rd failure inside 5 minutes', async () => {
    const twoFailuresUser = makeUser({
      failedLoginCount: 2,
      firstFailedLoginAt: new Date(NOW.getTime() - 60_000),
    })
    repository.findUserByEmail.mockResolvedValue(twoFailuresUser)
    repository.findUserByIdForUpdate.mockResolvedValue(twoFailuresUser)
    passwordHasher.compare.mockResolvedValue(false)

    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'wrong',
        requestId: 'req_lock3',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: ErrorCode.ERR_ACCOUNT_LOCKED,
        retryAfterSeconds: 900,
      }),
    )

    expect(repository.revokeAllSessionsForUser).toHaveBeenCalledWith(TX, USER_ID, NOW)
    expect(ephemeralStore.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID, ['jti-1', 'jti-2'])
    expect(notifications.dispatchLockoutNotice).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, requestId: 'req_lock3' }),
    )
    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_LOCKED }),
      ]),
    )
  })

  it('rejects replayed TOTP code within the same 30s step', async () => {
    const user = makeUser()
    repository.findUserByEmail.mockResolvedValue(user)
    repository.findUserByIdForUpdate.mockResolvedValue(user)
    repository.findActiveTotpFactor.mockResolvedValue(makeFactor())
    ephemeralStore.claimTotpStep.mockResolvedValue(false)

    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'SigmaDev!Alice2026',
        totpCode: '123456',
        requestId: 'req_replay',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))
  })

  it('validates active Redis sessions, refreshes idle TTL, and revokes on logout or expiry', async () => {
    await expect(service.validateActiveSession(undefined)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }),
    )

    jwt.verify.mockReturnValue({
      sub: USER_ID,
      jti: 'jti-1',
      role: Role.CUSTOMER,
      iat: 1000,
      exp: 9_999_999_999,
    })
    ephemeralStore.getSession.mockResolvedValue({
      userId: USER_ID,
      role: Role.CUSTOMER,
      jti: 'jti-1',
      issuedAt: NOW.toISOString(),
      absoluteExpiresAt: new Date(NOW.getTime() + 28_800_000).toISOString(),
    })

    const principal = await service.validateActiveSession('valid-jwt')
    expect(principal.jti).toBe('jti-1')
    expect(ephemeralStore.refreshSessionTtl).toHaveBeenCalledWith('jti-1', 900)

    repository.findUserById.mockResolvedValue(makeUser())
    const current = await service.getCurrentUser(principal)
    expect(current.user.phoneNumber).toBe('+1-555-0101')

    await service.logout(principal, 'req_logout')
    expect(repository.revokeSessionByJti).toHaveBeenCalledWith(TX, 'jti-1', NOW)
    expect(ephemeralStore.revokeSession).toHaveBeenCalledWith(USER_ID, 'jti-1')

    // Absolute expiry evicts session
    ephemeralStore.getSession.mockResolvedValue({
      userId: USER_ID,
      role: Role.CUSTOMER,
      jti: 'jti-1',
      issuedAt: NOW.toISOString(),
      absoluteExpiresAt: NOW.toISOString(),
    })
    await expect(service.validateActiveSession('valid-jwt')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }),
    )
    expect(ephemeralStore.revokeSession).toHaveBeenCalledWith(USER_ID, 'jti-1')
  })

  it('exposes session revocation, KYC security context, and cooldown status ports', async () => {
    const revokedCount = await service.revokeAllUserSessions(USER_ID)
    expect(revokedCount).toBe(2)

    repository.findUserById.mockResolvedValue(
      makeUser({
        kycVerified: true,
        recoveryCooldownUntil: new Date(NOW.getTime() + 3_600_000),
      }),
    )

    expect(await service.getUserSecurityContext(USER_ID)).toEqual({
      userId: USER_ID,
      role: Role.CUSTOMER,
      authStatus: UserAuthStatus.ACTIVE,
      kycVerified: true,
    })

    expect(await service.getCooldownStatus(USER_ID)).toEqual({
      active: true,
      cooldownUntil: new Date(NOW.getTime() + 3_600_000),
      dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
    })

    repository.findUserById.mockResolvedValue(null)
    expect(await service.getUserSecurityContext(USER_ID)).toBeNull()
    expect(await service.getCooldownStatus(USER_ID)).toEqual({
      active: false,
      cooldownUntil: null,
      dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
    })
  })

  it('evicts session in getCurrentUser if user became FROZEN', async () => {
    repository.findUserById.mockResolvedValue(makeUser({ authStatus: UserAuthStatus.FROZEN }))
    await expect(
      service.getCurrentUser({
        userId: USER_ID,
        role: Role.CUSTOMER,
        jti: 'jti-frozen',
        sessionIssuedAt: NOW.toISOString(),
        sessionIdleExpiresAt: NOW.toISOString(),
        sessionAbsoluteExpiresAt: NOW.toISOString(),
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }))
    expect(ephemeralStore.revokeSession).toHaveBeenCalledWith(USER_ID, 'jti-frozen')
  })

  it('handles verifyMfa challenge missing, frozen, locked, lockout trigger, and concurrent consume', async () => {
    ephemeralStore.getMfaChallenge.mockResolvedValue(null)
    await expect(
      service.verifyMfa({
        challengeToken: 'missing',
        totpCode: '123456',
        requestId: 'r1',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))

    ephemeralStore.getMfaChallenge.mockResolvedValue({
      userId: USER_ID,
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
    repository.findUserById.mockResolvedValue(makeUser({ authStatus: UserAuthStatus.FROZEN }))
    await expect(
      service.verifyMfa({
        challengeToken: 'chg',
        totpCode: '123456',
        requestId: 'r2',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    repository.findUserById.mockResolvedValue(
      makeUser({
        authStatus: UserAuthStatus.LOCKED,
        lockedUntil: new Date(NOW.getTime() + 60_000),
      }),
    )
    await expect(
      service.verifyMfa({
        challengeToken: 'chg',
        totpCode: '123456',
        requestId: 'r3',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_LOCKED }))

    const lockedAt2 = makeUser({ failedLoginCount: 2, firstFailedLoginAt: NOW })
    repository.findUserById.mockResolvedValue(lockedAt2)
    repository.findUserByIdForUpdate.mockResolvedValue(lockedAt2)
    repository.findActiveTotpFactor.mockResolvedValue(makeFactor())
    totp.verifyCode.mockReturnValue({ valid: false, matchedStep: null })
    await expect(
      service.verifyMfa({
        challengeToken: 'chg',
        totpCode: '000000',
        requestId: 'r4',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_LOCKED }))
    expect(ephemeralStore.deleteMfaChallenge).toHaveBeenCalled()

    totp.verifyCode.mockReturnValue({ valid: true, matchedStep: 999 })
    repository.findUserById.mockResolvedValue(makeUser())
    ephemeralStore.consumeMfaChallenge.mockResolvedValue(null)
    await expect(
      service.verifyMfa({
        challengeToken: 'chg',
        totpCode: '123456',
        requestId: 'r5',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))
  })

  it('covers inline non-MFA login, invalid inline TOTP, and tx-scoped session revocation', async () => {
    const noMfaUser = makeUser({ mfaEnabled: false })
    repository.findUserByEmail.mockResolvedValueOnce(noMfaUser)
    repository.findUserByIdForUpdate.mockResolvedValueOnce(noMfaUser)
    const directRes = await service.login({
      email: 'alice@sigma.local',
      password: 'pw',
      requestId: 'req_nomfa',
      ipAddress: '127.0.0.1',
      userAgent: null,
    })
    expect(directRes.mfaRequired).toBe(false)

    const mfaUser = makeUser({ failedLoginCount: 0 })
    repository.findUserByEmail.mockResolvedValueOnce(mfaUser)
    repository.findUserByIdForUpdate.mockResolvedValueOnce(mfaUser)
    repository.findActiveTotpFactor.mockResolvedValueOnce(null)
    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'pw',
        totpCode: '123456',
        requestId: 'req_nofac',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_CREDENTIALS }))

    // Handle concurrent FROZEN / LOCKED detected inside FOR UPDATE failure path
    repository.findUserByEmail.mockResolvedValueOnce(makeUser())
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    passwordHasher.compare.mockResolvedValueOnce(false)
    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'wrong',
        requestId: 'req_race_frozen',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    repository.findUserByEmail.mockResolvedValueOnce(makeUser())
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({
        authStatus: UserAuthStatus.LOCKED,
        lockedUntil: new Date(NOW.getTime() + 30_000),
      }),
    )
    passwordHasher.compare.mockResolvedValueOnce(false)
    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'wrong',
        requestId: 'req_race_locked',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_LOCKED }))

    // validateActiveSession edge branches
    jwt.verify.mockReturnValueOnce(null)
    await expect(service.validateActiveSession('bad-jwt')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }),
    )

    jwt.verify.mockReturnValueOnce({
      sub: USER_ID,
      jti: 'jti-1',
      role: Role.CUSTOMER,
      iat: 1000,
      exp: 9_999_999_999,
    })
    ephemeralStore.getSession.mockResolvedValueOnce(null)
    await expect(service.validateActiveSession('missing-session')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }),
    )

    jwt.verify.mockReturnValueOnce({
      sub: USER_ID,
      jti: 'jti-1',
      role: Role.CUSTOMER,
      iat: 1000,
      exp: 9_999_999_999,
    })
    ephemeralStore.getSession.mockResolvedValueOnce({
      userId: USER_ID,
      role: Role.CUSTOMER,
      jti: 'jti-1',
      issuedAt: NOW.toISOString(),
      absoluteExpiresAt: new Date(NOW.getTime() + 28_800_000).toISOString(),
    })
    ephemeralStore.refreshSessionTtl.mockResolvedValueOnce(false)
    await expect(service.validateActiveSession('ttl-race')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_UNAUTHORIZED_ACCESS }),
    )

    expect(await service.revokeSessionsInTx(TX, USER_ID)).toEqual(['jti-1', 'jti-2'])
    expect(ephemeralStore.revokeAllUserSessions).not.toHaveBeenCalled()
    expect(await service.evictRevokedSessionsFromCache(USER_ID, ['jti-1'])).toBe(2)
    expect(ephemeralStore.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID, ['jti-1'])

    ephemeralStore.revokeAllUserSessions.mockClear()
    unitOfWork.run.mockRejectedValueOnce(new Error('db rollback'))
    await expect(service.revokeAllUserSessions(USER_ID)).rejects.toThrowError('db rollback')
    expect(ephemeralStore.revokeAllUserSessions).not.toHaveBeenCalled()
  })

  it('freezes the owner login in the caller transaction and releases it only after locking (#126)', async () => {
    repository.findUserByIdForUpdate.mockResolvedValueOnce(makeUser({ version: 4 }))
    await service.freezeUserInTx(TX, USER_ID, NOW)
    expect(repository.findUserByIdForUpdate).toHaveBeenCalledWith(TX, USER_ID)
    expect(repository.updateUserAuthState).toHaveBeenCalledWith(TX, {
      userId: USER_ID,
      expectedVersion: 4,
      authStatus: UserAuthStatus.FROZEN,
      updatedAt: NOW,
    })

    // Already frozen (second frozen account): no write.
    repository.updateUserAuthState.mockClear()
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    await service.freezeUserInTx(TX, USER_ID, NOW)
    expect(repository.updateUserAuthState).not.toHaveBeenCalled()

    // The guard is evaluated only after the user row lock is held.
    const order: string[] = []
    repository.findUserByIdForUpdate.mockImplementationOnce(async () => {
      order.push('lock')
      return makeUser({ authStatus: UserAuthStatus.FROZEN, version: 7 })
    })
    const released = await service.releaseUserFreezeInTx(TX, USER_ID, NOW, async () => {
      order.push('guard')
      return true
    })
    expect(order).toEqual(['lock', 'guard'])
    expect(released).toBe(UserAuthStatus.ACTIVE)
    expect(repository.updateUserAuthState).toHaveBeenCalledWith(TX, {
      userId: USER_ID,
      expectedVersion: 7,
      authStatus: UserAuthStatus.ACTIVE,
      updatedAt: NOW,
    })

    // Another account still frozen: the user stays FROZEN.
    repository.updateUserAuthState.mockClear()
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.FROZEN }),
    )
    await expect(service.releaseUserFreezeInTx(TX, USER_ID, NOW, async () => false)).resolves.toBe(
      UserAuthStatus.FROZEN,
    )
    expect(repository.updateUserAuthState).not.toHaveBeenCalled()

    // A user who is not FROZEN is left as is, and the guard is not needed.
    const guard = vi.fn(async () => true)
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ authStatus: UserAuthStatus.LOCKED }),
    )
    await expect(service.releaseUserFreezeInTx(TX, USER_ID, NOW, guard)).resolves.toBe(
      UserAuthStatus.LOCKED,
    )
    expect(guard).not.toHaveBeenCalled()
    expect(repository.updateUserAuthState).not.toHaveBeenCalled()

    // An account owner with no user row is a data-integrity fault, not a business error.
    repository.findUserByIdForUpdate.mockResolvedValueOnce(null)
    await expect(service.freezeUserInTx(TX, USER_ID, NOW)).rejects.toThrowError(RangeError)
    repository.findUserByIdForUpdate.mockResolvedValueOnce(null)
    await expect(service.releaseUserFreezeInTx(TX, USER_ID, NOW, guard)).rejects.toThrowError(
      RangeError,
    )
  })

  it('commits audit telemetry before throwing when concurrent FROZEN or LOCKED state is observed inside #issueSession', async () => {
    let settledTxCallbacks = 0
    unitOfWork.run.mockImplementation(async (work) => {
      const result = await work(TX)
      settledTxCallbacks += 1
      return result
    })

    repository.findUserByEmail.mockResolvedValueOnce(makeUser({ mfaEnabled: false }))
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({ mfaEnabled: false, authStatus: UserAuthStatus.FROZEN }),
    )

    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'pw',
        requestId: 'req_issue_race_frozen',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }))

    expect(settledTxCallbacks).toBe(1)
    expect(loginLogWriter.append).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        failureReason: ErrorCode.ERR_ACCOUNT_FROZEN,
        requestId: 'req_issue_race_frozen',
      }),
    )
    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN }),
      ]),
    )

    repository.findUserByEmail.mockResolvedValueOnce(makeUser({ mfaEnabled: false }))
    repository.findUserByIdForUpdate.mockResolvedValueOnce(
      makeUser({
        mfaEnabled: false,
        authStatus: UserAuthStatus.LOCKED,
        lockedUntil: new Date(NOW.getTime() + 90_000),
      }),
    )

    await expect(
      service.login({
        email: 'alice@sigma.local',
        password: 'pw',
        requestId: 'req_issue_race_locked',
        ipAddress: '127.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: ErrorCode.ERR_ACCOUNT_LOCKED,
        retryAfterSeconds: 90,
      }),
    )

    expect(settledTxCallbacks).toBe(2)
    expect(loginLogWriter.append).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        failureReason: ErrorCode.ERR_ACCOUNT_LOCKED,
        requestId: 'req_issue_race_locked',
      }),
    )
    expect(outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_LOCKED }),
      ]),
    )
  })
})
