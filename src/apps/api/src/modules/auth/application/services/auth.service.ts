import { Inject, Injectable } from '@nestjs/common'

import { AUTH_EPHEMERAL_STORE_TOKEN } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import { AUTH_REPOSITORY_TOKEN } from '@/modules/auth/application/ports/auth-repository.port.js'
import { AUTH_UNIT_OF_WORK_TOKEN } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { JWT_PORT_TOKEN } from '@/modules/auth/application/ports/jwt.port.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  AUTH_OUTBOX_EVENT_TYPE,
  toAuthOutboxMessage,
} from '@/modules/auth/application/services/auth-outbox.mapper.js'
import {
  MFA_CHALLENGE_TTL_SECONDS,
  MFA_RECOVERY_DAILY_OUTBOUND_CAP,
  TOTP_REPLAY_TTL_SECONDS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import {
  applyFailedAuthAttempt,
  evaluateLoginGate,
} from '@/modules/auth/domain/policies/lockout.policy.js'
import { isCooldownActive } from '@/modules/auth/domain/policies/recovery.policy.js'
import {
  createSessionLifetime,
  refreshSessionLifetime,
} from '@/modules/auth/domain/policies/session-lifetime.policy.js'
import { LOGIN_LOG_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/login-log-writer.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type {
  AuthRepositoryPort,
  AuthUserRecord,
} from '@/modules/auth/application/ports/auth-repository.port.js'
import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { JwtPort } from '@/modules/auth/application/ports/jwt.port.js'
import type { NotificationDispatcherPort } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type {
  RecoveryCooldownPort,
  RecoveryCooldownStatus,
} from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type {
  SessionRevocationPort,
  UserLoginStatus,
} from '@/modules/auth/application/ports/session-revocation.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type {
  UserKycStatusPort,
  UserSecurityContext,
} from '@/modules/auth/application/ports/user-kyc-status.port.js'
import type { LoginLogWriterPort } from '@/modules/outbox/application/ports/login-log-writer.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export interface RequestTelemetry {
  readonly requestId: string
  readonly ipAddress: string
  readonly userAgent: string | null
}

export interface LoginCommand extends RequestTelemetry {
  readonly email: string
  readonly password: string
  readonly totpCode?: string
}

export interface VerifyMfaCommand extends RequestTelemetry {
  readonly challengeToken: string
  readonly totpCode: string
}

export interface PublicUserProfileView {
  readonly userId: string
  readonly email: string
  readonly fullName: string
  readonly phoneNumber: string
  readonly role: RoleValue
  readonly authStatus: 'ACTIVE' | 'LOCKED' | 'FROZEN'
  readonly mfaEnabled: boolean
  readonly kycVerified: boolean
  readonly lockedUntil: string | null
  readonly recoveryCooldownUntil: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AuthSessionPayloadView {
  readonly mfaRequired: false
  readonly user: PublicUserProfileView
  readonly sessionIdleExpiresAt: string
  readonly sessionAbsoluteExpiresAt: string
}

export type LoginServiceResult =
  | {
      readonly mfaRequired: true
      readonly body: {
        readonly mfaRequired: true
        readonly challengeToken: string
        readonly challengeExpiresAt: string
      }
    }
  | {
      readonly mfaRequired: false
      readonly body: AuthSessionPayloadView
      readonly jwtToken: string
      readonly csrfToken: string
    }

export interface CompletedSessionResult {
  readonly body: AuthSessionPayloadView
  readonly jwtToken: string
  readonly csrfToken: string
}

export interface CurrentUserResult {
  readonly user: PublicUserProfileView
  readonly sessionIdleExpiresAt: string
  readonly sessionAbsoluteExpiresAt: string
}

export interface AuthenticatedPrincipalContext {
  readonly userId: string
  readonly role: RoleValue
  readonly jti: string
  readonly sessionIssuedAt: string
  readonly sessionIdleExpiresAt: string
  readonly sessionAbsoluteExpiresAt: string
}

@Injectable()
export class AuthService implements SessionRevocationPort, UserKycStatusPort, RecoveryCooldownPort {
  constructor(
    @Inject(AUTH_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AuthUnitOfWorkPort,
    @Inject(AUTH_REPOSITORY_TOKEN)
    private readonly repository: AuthRepositoryPort,
    @Inject(AUTH_EPHEMERAL_STORE_TOKEN)
    private readonly ephemeralStore: AuthEphemeralStorePort,
    @Inject(PASSWORD_HASHER_TOKEN)
    private readonly passwordHasher: PasswordHasherPort,
    @Inject(JWT_PORT_TOKEN)
    private readonly jwt: JwtPort,
    @Inject(TOTP_PORT_TOKEN)
    private readonly totp: TotpPort,
    @Inject(FIELD_CRYPTO_TOKEN)
    private readonly fieldCrypto: FieldCryptoPort,
    @Inject(NOTIFICATION_DISPATCHER_TOKEN)
    private readonly notifications: NotificationDispatcherPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(LOGIN_LOG_WRITER_PORT_TOKEN)
    private readonly loginLogWriter: LoginLogWriterPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async login(command: LoginCommand): Promise<LoginServiceResult> {
    const normalizedEmail = command.email.trim().toLowerCase()
    const now = this.clock.now()
    const user = await this.repository.findUserByEmail(normalizedEmail)

    if (user === null) {
      await this.passwordHasher.dummyCompare(command.password)
      await this.#recordLoginTelemetry({
        userId: null,
        emailAttempted: normalizedEmail,
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_INVALID_CREDENTIALS,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_FAILED,
        role: null,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
    }

    // SR-1.2 & UC-01 Ext 1a explicitly require FROZEN/LOCKED rejection before credential use.
    const preGate = evaluateLoginGate(user, now)
    if (preGate.status === 'FROZEN') {
      await this.#recordLoginTelemetry({
        userId: user.userId,
        emailAttempted: normalizedEmail,
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_ACCOUNT_FROZEN,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN,
        role: user.role,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }
    if (preGate.status === 'LOCKED') {
      await this.#recordLoginTelemetry({
        userId: user.userId,
        emailAttempted: normalizedEmail,
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_ACCOUNT_LOCKED,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_LOCKED,
        role: user.role,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: preGate.retryAfterSeconds,
      })
    }

    const passwordMatches = await this.passwordHasher.compare(command.password, user.passwordHash)
    if (!passwordMatches) {
      await this.#handleFailedAuthAttempt(user.userId, normalizedEmail, command, now)
    }

    if (command.totpCode === undefined && user.mfaEnabled) {
      if (preGate.status === 'AUTO_UNLOCK') {
        await this.#autoUnlockExpiredLockout(user.userId, command, now)
      }
      const challengeToken = `mfa_chg_${this.fieldCrypto.generateRandomHex(24)}`
      const challengeHash = this.fieldCrypto.sha256Hex(challengeToken)
      const challengeExpiresAt = new Date(
        now.getTime() + MFA_CHALLENGE_TTL_SECONDS * 1000,
      ).toISOString()

      await this.ephemeralStore.setMfaChallenge(
        challengeHash,
        { userId: user.userId, expiresAt: challengeExpiresAt },
        MFA_CHALLENGE_TTL_SECONDS,
      )

      return {
        mfaRequired: true,
        body: {
          mfaRequired: true,
          challengeToken,
          challengeExpiresAt,
        },
      }
    }

    if (user.mfaEnabled) {
      const totpValid = await this.#verifyTotpForUser(user.userId, command.totpCode ?? '', now)
      if (!totpValid) {
        await this.#handleFailedAuthAttempt(user.userId, normalizedEmail, command, now)
      }
    }

    const completed = await this.#issueSession(user.userId, normalizedEmail, command, now)
    return {
      mfaRequired: false,
      body: completed.body,
      jwtToken: completed.jwtToken,
      csrfToken: completed.csrfToken,
    }
  }

  async verifyMfa(command: VerifyMfaCommand): Promise<CompletedSessionResult> {
    const now = this.clock.now()
    const challengeHash = this.fieldCrypto.sha256Hex(command.challengeToken)
    const challenge = await this.ephemeralStore.getMfaChallenge(challengeHash)

    if (challenge === null) {
      await this.#recordLoginTelemetry({
        userId: null,
        emailAttempted: 'mfa-challenge',
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_INVALID_CREDENTIALS,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_FAILED,
        role: null,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
    }

    const user = await this.repository.findUserById(challenge.userId)
    if (user === null) {
      await this.ephemeralStore.deleteMfaChallenge(challengeHash)
      throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
    }

    const gate = evaluateLoginGate(user, now)
    if (gate.status === 'FROZEN') {
      await this.ephemeralStore.deleteMfaChallenge(challengeHash)
      await this.#recordLoginTelemetry({
        userId: user.userId,
        emailAttempted: user.email,
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_ACCOUNT_FROZEN,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN,
        role: user.role,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }
    if (gate.status === 'LOCKED') {
      await this.ephemeralStore.deleteMfaChallenge(challengeHash)
      await this.#recordLoginTelemetry({
        userId: user.userId,
        emailAttempted: user.email,
        outcome: 'FAILURE',
        failureReason: ErrorCode.ERR_ACCOUNT_LOCKED,
        eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_LOCKED,
        role: user.role,
        telemetry: command,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: gate.retryAfterSeconds,
      })
    }

    const totpValid = await this.#verifyTotpForUser(user.userId, command.totpCode, now)
    if (!totpValid) {
      await this.#handleFailedAuthAttempt(user.userId, user.email, command, now, challengeHash)
    }

    const consumed = await this.ephemeralStore.consumeMfaChallenge(challengeHash)
    if (consumed === null) {
      throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
    }

    return this.#issueSession(user.userId, user.email, command, now)
  }

  async validateActiveSession(
    cookieToken: string | undefined,
  ): Promise<AuthenticatedPrincipalContext> {
    if (!cookieToken || cookieToken.trim().length === 0) {
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    const now = this.clock.now()
    const claims = this.jwt.verify(cookieToken, Math.floor(now.getTime() / 1000))
    if (claims === null) {
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    const activeSession = await this.ephemeralStore.getSession(claims.jti)
    if (
      activeSession === null ||
      activeSession.userId !== claims.sub ||
      activeSession.role !== claims.role
    ) {
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    const absoluteExpiresAt = new Date(activeSession.absoluteExpiresAt)
    const refreshed = refreshSessionLifetime(absoluteExpiresAt, now)
    if (refreshed.expired) {
      await this.ephemeralStore.revokeSession(activeSession.userId, activeSession.jti)
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    const updated = await this.ephemeralStore.refreshSessionTtl(
      activeSession.jti,
      refreshed.ttlSeconds,
    )
    if (!updated) {
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    return {
      userId: activeSession.userId,
      role: activeSession.role,
      jti: activeSession.jti,
      sessionIssuedAt: activeSession.issuedAt,
      sessionIdleExpiresAt: refreshed.idleExpiresAt.toISOString(),
      sessionAbsoluteExpiresAt: activeSession.absoluteExpiresAt,
    }
  }

  async getCurrentUser(principal: AuthenticatedPrincipalContext): Promise<CurrentUserResult> {
    const user = await this.repository.findUserById(principal.userId)
    if (user === null || user.authStatus === UserAuthStatus.FROZEN) {
      await this.ephemeralStore.revokeSession(principal.userId, principal.jti)
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    return {
      user: this.#toPublicUserProfile(user),
      sessionIdleExpiresAt: principal.sessionIdleExpiresAt,
      sessionAbsoluteExpiresAt: principal.sessionAbsoluteExpiresAt,
    }
  }

  async logout(principal: AuthenticatedPrincipalContext, requestId: string): Promise<void> {
    const now = this.clock.now()
    await this.unitOfWork.run(async (tx) => {
      await this.repository.revokeSessionByJti(tx, principal.jti, now)
      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGOUT_COMPLETED,
          aggregateType: 'session',
          aggregateId: principal.userId,
          actorId: principal.userId,
          role: principal.role,
          resourceType: 'session',
          resourceId: principal.jti,
          outcome: 'SUCCESS',
          reasonCode: null,
          requestId,
          occurredAt: now,
        }),
      ])
    })

    await this.ephemeralStore.revokeSession(principal.userId, principal.jti)
  }

  async revokeAllUserSessions(userId: string): Promise<number> {
    const now = this.clock.now()
    const revokedJtis = await this.unitOfWork.run((tx) =>
      this.repository.revokeAllSessionsForUser(tx, userId, now),
    )

    return this.evictRevokedSessionsFromCache(userId, revokedJtis)
  }

  async revokeSessionsInTx(tx: TransactionContext, userId: string): Promise<readonly string[]> {
    return this.repository.revokeAllSessionsForUser(tx, userId, this.clock.now())
  }

  async freezeUserInTx(tx: TransactionContext, userId: string, occurredAt: Date): Promise<void> {
    const user = await this.repository.findUserByIdForUpdate(tx, userId)
    if (user === null) {
      throw new RangeError('Account owner has no user record.')
    }
    if (user.authStatus === UserAuthStatus.FROZEN) {
      return
    }
    await this.repository.updateUserAuthState(tx, {
      userId,
      expectedVersion: user.version,
      authStatus: UserAuthStatus.FROZEN,
      updatedAt: occurredAt,
    })
  }

  async releaseUserFreezeInTx(
    tx: TransactionContext,
    userId: string,
    occurredAt: Date,
    canRelease: () => Promise<boolean>,
  ): Promise<UserLoginStatus> {
    const user = await this.repository.findUserByIdForUpdate(tx, userId)
    if (user === null) {
      throw new RangeError('Account owner has no user record.')
    }
    if (user.authStatus !== UserAuthStatus.FROZEN || !(await canRelease())) {
      return user.authStatus
    }
    await this.repository.updateUserAuthState(tx, {
      userId,
      expectedVersion: user.version,
      authStatus: UserAuthStatus.ACTIVE,
      updatedAt: occurredAt,
    })
    return UserAuthStatus.ACTIVE
  }

  async evictRevokedSessionsFromCache(
    userId: string,
    revokedJtis: readonly string[],
  ): Promise<number> {
    return this.ephemeralStore.revokeAllUserSessions(userId, revokedJtis)
  }

  async getUserSecurityContext(userId: string): Promise<UserSecurityContext | null> {
    const user = await this.repository.findUserById(userId)
    if (user === null) {
      return null
    }
    return {
      userId: user.userId,
      role: user.role,
      authStatus: user.authStatus,
      kycVerified: user.kycVerified,
    }
  }

  async getCooldownStatus(userId: string): Promise<RecoveryCooldownStatus> {
    const user = await this.repository.findUserById(userId)
    if (user === null) {
      return {
        active: false,
        cooldownUntil: null,
        dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
      }
    }
    const now = this.clock.now()
    const active = isCooldownActive(user.recoveryCooldownUntil, now)
    return {
      active,
      cooldownUntil: active ? user.recoveryCooldownUntil : null,
      dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
    }
  }

  async #verifyTotpForUser(userId: string, totpCode: string, now: Date): Promise<boolean> {
    const factor = await this.repository.findActiveTotpFactor(userId)
    if (factor === null || !factor.isActive) {
      return false
    }
    const base32Secret = this.fieldCrypto.decrypt(factor.mfaSecretEncrypted)
    const verification = this.totp.verifyCode(base32Secret, totpCode, now)
    if (!verification.valid || verification.matchedStep === null) {
      return false
    }
    return this.ephemeralStore.claimTotpStep(
      userId,
      verification.matchedStep,
      TOTP_REPLAY_TTL_SECONDS,
    )
  }

  async #handleFailedAuthAttempt(
    userId: string,
    emailAttempted: string,
    telemetry: RequestTelemetry,
    now: Date,
    challengeHashToDeleteOnLockout?: string,
  ): Promise<never> {
    const outcome = await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, userId)
      if (lockedUser === null) {
        throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
      }

      const gate = evaluateLoginGate(lockedUser, now)
      if (gate.status === 'FROZEN') {
        await this.#writeLoginAndOutbox(tx, {
          userId: lockedUser.userId,
          emailAttempted,
          outcome: 'FAILURE',
          failureReason: ErrorCode.ERR_ACCOUNT_FROZEN,
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN,
          role: lockedUser.role,
          telemetry,
          occurredAt: now,
        })
        return { kind: 'FROZEN' as const }
      }
      if (gate.status === 'LOCKED') {
        await this.#writeLoginAndOutbox(tx, {
          userId: lockedUser.userId,
          emailAttempted,
          outcome: 'FAILURE',
          failureReason: ErrorCode.ERR_ACCOUNT_LOCKED,
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_LOCKED,
          role: lockedUser.role,
          telemetry,
          occurredAt: now,
        })
        return { kind: 'LOCKED' as const, retryAfterSeconds: gate.retryAfterSeconds }
      }

      const baselineState =
        gate.status === 'AUTO_UNLOCK'
          ? {
              authStatus: UserAuthStatus.ACTIVE,
              failedLoginCount: 0,
              firstFailedLoginAt: null,
              lockedUntil: null,
            }
          : lockedUser

      const attempt = applyFailedAuthAttempt(baselineState, now)
      await this.repository.updateUserAuthState(tx, {
        userId: lockedUser.userId,
        expectedVersion: lockedUser.version,
        authStatus: attempt.authStatus,
        failedLoginCount: attempt.failedLoginCount,
        firstFailedLoginAt: attempt.firstFailedLoginAt,
        lockedUntil: attempt.lockedUntil,
        updatedAt: now,
      })

      const failureReason = attempt.triggeredLockout
        ? ErrorCode.ERR_ACCOUNT_LOCKED
        : ErrorCode.ERR_INVALID_CREDENTIALS
      const eventType = attempt.triggeredLockout
        ? AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_LOCKED
        : AUTH_OUTBOX_EVENT_TYPE.LOGIN_FAILED

      let revokedJtis: readonly string[] = []
      if (attempt.triggeredLockout) {
        revokedJtis = await this.repository.revokeAllSessionsForUser(tx, lockedUser.userId, now)
      }

      await this.#writeLoginAndOutbox(tx, {
        userId: lockedUser.userId,
        emailAttempted,
        outcome: 'FAILURE',
        failureReason,
        eventType,
        role: lockedUser.role,
        telemetry,
        occurredAt: now,
      })

      return {
        kind: attempt.triggeredLockout ? ('TRIGGERED_LOCKOUT' as const) : ('INVALID' as const),
        email: lockedUser.email,
        lockedUntil: attempt.lockedUntil,
        retryAfterSeconds: attempt.retryAfterSeconds ?? 900,
        revokedJtis,
      }
    })

    if (outcome.kind === 'FROZEN') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }
    if (outcome.kind === 'LOCKED') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }
    if (outcome.kind === 'TRIGGERED_LOCKOUT') {
      await this.ephemeralStore.revokeAllUserSessions(userId, outcome.revokedJtis)
      if (challengeHashToDeleteOnLockout !== undefined) {
        await this.ephemeralStore.deleteMfaChallenge(challengeHashToDeleteOnLockout)
      }
      if (outcome.lockedUntil !== null) {
        await this.notifications.dispatchLockoutNotice({
          userId,
          email: outcome.email,
          lockedUntil: outcome.lockedUntil,
          requestId: telemetry.requestId,
        })
      }
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }

    throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
  }

  async #autoUnlockExpiredLockout(
    userId: string,
    telemetry: RequestTelemetry,
    now: Date,
  ): Promise<void> {
    await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, userId)
      if (lockedUser === null) {
        return
      }
      const gate = evaluateLoginGate(lockedUser, now)
      if (gate.status !== 'AUTO_UNLOCK') {
        return
      }
      await this.repository.updateUserAuthState(tx, {
        userId: lockedUser.userId,
        expectedVersion: lockedUser.version,
        authStatus: UserAuthStatus.ACTIVE,
        failedLoginCount: 0,
        firstFailedLoginAt: null,
        lockedUntil: null,
        updatedAt: now,
      })
      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOCKOUT_EXPIRED,
          aggregateType: 'user',
          aggregateId: lockedUser.userId,
          actorId: lockedUser.userId,
          role: lockedUser.role,
          resourceType: 'user',
          resourceId: lockedUser.userId,
          outcome: 'SUCCESS',
          reasonCode: null,
          requestId: telemetry.requestId,
          occurredAt: now,
        }),
      ])
    })
  }

  async #issueSession(
    userId: string,
    emailAttempted: string,
    telemetry: RequestTelemetry,
    now: Date,
  ): Promise<CompletedSessionResult> {
    const lifetime = createSessionLifetime(now)
    const jti = this.idGenerator.nextId()

    const txOutcome = await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, userId)
      if (lockedUser === null) {
        return { kind: 'NOT_FOUND' as const }
      }

      const gate = evaluateLoginGate(lockedUser, now)
      if (gate.status === 'FROZEN') {
        await this.#writeLoginAndOutbox(tx, {
          userId: lockedUser.userId,
          emailAttempted,
          outcome: 'FAILURE',
          failureReason: ErrorCode.ERR_ACCOUNT_FROZEN,
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN,
          role: lockedUser.role,
          telemetry,
          occurredAt: now,
        })
        return { kind: 'FROZEN' as const }
      }
      if (gate.status === 'LOCKED') {
        await this.#writeLoginAndOutbox(tx, {
          userId: lockedUser.userId,
          emailAttempted,
          outcome: 'FAILURE',
          failureReason: ErrorCode.ERR_ACCOUNT_LOCKED,
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_LOCKED,
          role: lockedUser.role,
          telemetry,
          occurredAt: now,
        })
        return { kind: 'LOCKED' as const, retryAfterSeconds: gate.retryAfterSeconds }
      }

      const needsCounterReset =
        lockedUser.authStatus !== UserAuthStatus.ACTIVE ||
        lockedUser.failedLoginCount !== 0 ||
        lockedUser.firstFailedLoginAt !== null ||
        lockedUser.lockedUntil !== null

      let currentUser = lockedUser
      if (needsCounterReset) {
        await this.repository.updateUserAuthState(tx, {
          userId: lockedUser.userId,
          expectedVersion: lockedUser.version,
          authStatus: UserAuthStatus.ACTIVE,
          failedLoginCount: 0,
          firstFailedLoginAt: null,
          lockedUntil: null,
          updatedAt: now,
        })
        currentUser = {
          ...lockedUser,
          authStatus: UserAuthStatus.ACTIVE,
          failedLoginCount: 0,
          firstFailedLoginAt: null,
          lockedUntil: null,
          version: lockedUser.version + 1,
          updatedAt: now,
        }
      }

      await this.repository.createSession(tx, {
        userId: lockedUser.userId,
        jti,
        issuedAt: lifetime.issuedAt,
        lastActiveAt: lifetime.issuedAt,
        expiresAt: lifetime.absoluteExpiresAt,
      })

      const outboxMessages = [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_SUCCEEDED,
          aggregateType: 'session',
          aggregateId: lockedUser.userId,
          actorId: lockedUser.userId,
          role: lockedUser.role,
          resourceType: 'session',
          resourceId: jti,
          outcome: 'SUCCESS',
          reasonCode: null,
          requestId: telemetry.requestId,
          occurredAt: now,
        }),
      ]
      if (gate.status === 'AUTO_UNLOCK') {
        outboxMessages.unshift(
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType: AUTH_OUTBOX_EVENT_TYPE.LOCKOUT_EXPIRED,
            aggregateType: 'user',
            aggregateId: lockedUser.userId,
            actorId: lockedUser.userId,
            role: lockedUser.role,
            resourceType: 'user',
            resourceId: lockedUser.userId,
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: telemetry.requestId,
            occurredAt: now,
          }),
        )
      }

      await this.loginLogWriter.append(tx, {
        userId: lockedUser.userId,
        emailAttempted,
        outcome: 'SUCCESS',
        failureReason: null,
        ipAddress: telemetry.ipAddress,
        userAgent: telemetry.userAgent,
        requestId: telemetry.requestId,
        occurredAt: now,
      })
      await this.outboxWriter.append(tx, outboxMessages)

      return { kind: 'ISSUED' as const, user: currentUser }
    })

    if (txOutcome.kind === 'NOT_FOUND') {
      throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
    }
    if (txOutcome.kind === 'FROZEN') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }
    if (txOutcome.kind === 'LOCKED') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: txOutcome.retryAfterSeconds,
      })
    }

    const updatedUser = txOutcome.user

    await this.ephemeralStore.setSession(
      {
        userId: updatedUser.userId,
        role: updatedUser.role,
        jti,
        issuedAt: lifetime.issuedAt.toISOString(),
        absoluteExpiresAt: lifetime.absoluteExpiresAt.toISOString(),
      },
      lifetime.idleTtlSeconds,
    )

    const iatSeconds = Math.floor(lifetime.issuedAt.getTime() / 1000)
    const expSeconds = Math.floor(lifetime.absoluteExpiresAt.getTime() / 1000)
    const jwtToken = this.jwt.sign({
      sub: updatedUser.userId,
      jti,
      role: updatedUser.role,
      iat: iatSeconds,
      exp: expSeconds,
    })
    const csrfToken = this.fieldCrypto.generateRandomHex(32)

    return {
      body: {
        mfaRequired: false,
        user: this.#toPublicUserProfile(updatedUser),
        sessionIdleExpiresAt: lifetime.idleExpiresAt.toISOString(),
        sessionAbsoluteExpiresAt: lifetime.absoluteExpiresAt.toISOString(),
      },
      jwtToken,
      csrfToken,
    }
  }

  async #recordLoginTelemetry(input: {
    readonly userId: string | null
    readonly emailAttempted: string
    readonly outcome: 'SUCCESS' | 'FAILURE'
    readonly failureReason: string | null
    readonly eventType: (typeof AUTH_OUTBOX_EVENT_TYPE)[keyof typeof AUTH_OUTBOX_EVENT_TYPE]
    readonly role: RoleValue | null
    readonly telemetry: RequestTelemetry
    readonly occurredAt: Date
  }): Promise<void> {
    await this.unitOfWork.run((tx) => this.#writeLoginAndOutbox(tx, input))
  }

  async #writeLoginAndOutbox(
    tx: TransactionContext,
    input: {
      readonly userId: string | null
      readonly emailAttempted: string
      readonly outcome: 'SUCCESS' | 'FAILURE'
      readonly failureReason: string | null
      readonly eventType: (typeof AUTH_OUTBOX_EVENT_TYPE)[keyof typeof AUTH_OUTBOX_EVENT_TYPE]
      readonly role: RoleValue | null
      readonly telemetry: RequestTelemetry
      readonly occurredAt: Date
    },
  ): Promise<void> {
    await this.loginLogWriter.append(tx, {
      userId: input.userId,
      emailAttempted: input.emailAttempted,
      outcome: input.outcome,
      failureReason: input.failureReason,
      ipAddress: input.telemetry.ipAddress,
      userAgent: input.telemetry.userAgent,
      requestId: input.telemetry.requestId,
      occurredAt: input.occurredAt,
    })
    await this.outboxWriter.append(tx, [
      toAuthOutboxMessage({
        eventId: this.idGenerator.nextId(),
        eventType: input.eventType,
        aggregateType: 'user',
        aggregateId: input.userId,
        actorId: input.userId,
        role: input.role,
        resourceType: 'user',
        resourceId: input.userId,
        outcome: input.outcome,
        reasonCode: input.failureReason,
        requestId: input.telemetry.requestId,
        occurredAt: input.occurredAt,
      }),
    ])
  }

  #toPublicUserProfile(user: AuthUserRecord): PublicUserProfileView {
    return {
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
      phoneNumber: this.fieldCrypto.decrypt(user.phoneNumber),
      role: user.role,
      authStatus: user.authStatus,
      mfaEnabled: user.mfaEnabled,
      kycVerified: user.kycVerified,
      lockedUntil: user.lockedUntil?.toISOString() ?? null,
      recoveryCooldownUntil: user.recoveryCooldownUntil?.toISOString() ?? null,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    }
  }
}
