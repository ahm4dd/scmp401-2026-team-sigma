import { Inject, Injectable } from '@nestjs/common'

import { AUTH_EPHEMERAL_STORE_TOKEN } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import { AUTH_REPOSITORY_TOKEN } from '@/modules/auth/application/ports/auth-repository.port.js'
import { AUTH_UNIT_OF_WORK_TOKEN } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  AUTH_OUTBOX_EVENT_TYPE,
  toAuthOutboxMessage,
} from '@/modules/auth/application/services/auth-outbox.mapper.js'
import {
  DEFAULT_CURRENCY,
  MAX_RECOVERY_FAILED_ATTEMPTS,
  MFA_RECOVERY_DAILY_OUTBOUND_CAP,
  PASSWORD_HISTORY_LIMIT,
  RECOVERY_PURPOSE,
  RESET_TOKEN_TTL_MINUTES,
  RESET_TOKEN_TTL_MS,
  TOTP_REPLAY_TTL_SECONDS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import {
  assertRecoveryEligible,
  computeCooldownExpiry,
  isRecoveryTokenUsable,
} from '@/modules/auth/domain/policies/recovery.policy.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type {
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
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export interface PasswordRecoveryRequestCommand {
  readonly email: string
  readonly requestId: string
}

export interface PasswordRecoveryRequestedView {
  readonly accepted: true
  readonly message: string
  readonly tokenTtlMinutes: number
}

export interface PasswordRecoveryConfirmCommand {
  readonly resetToken: string
  readonly newPassword: string
  readonly totpCode?: string
  readonly backupCode?: string
  readonly requestId: string
}

export interface PasswordRecoveryConfirmedView {
  readonly status: 'PASSWORD_RESET_COMPLETED'
  readonly sessionsRevoked: true
  readonly completedAt: string
}

export interface MfaRecoveryCommand {
  readonly email: string
  readonly recoveryMethod: 'BACKUP_CODE' | 'STAFF_KYC_VERIFICATION'
  readonly backupCode?: string
  readonly staffVerificationReference?: string
  readonly requestId: string
}

export interface MfaRecoveryCompletedView {
  readonly status: 'MFA_RECOVERY_COMPLETED'
  readonly sessionsRevoked: true
  readonly recoveryCooldownUntil: string
  readonly dailyOutboundCap: string
  readonly currency: 'USD'
  readonly completedAt: string
  /** One-time `otpauth://` URI for the new factor (#124). Never logged or persisted. */
  readonly totpProvisioningUri: string
}

export interface StaffKycReferenceCommand {
  readonly userId: string
  readonly reasonCode: string
  readonly complianceNote?: string
  readonly stepUpToken: string | undefined
  readonly requestId: string
}

export interface StaffKycReferenceView {
  readonly userId: string
  /** Bearer secret for `recover/mfa`: returned once, never logged or audited (#125). */
  readonly staffVerificationReference: string
  readonly issuedBy: string
  readonly reasonCode: string
  readonly expiresAt: string
}

export interface UnlockAccountCommand {
  readonly userId: string
  readonly reasonCode: string
  readonly complianceNote?: string
  readonly stepUpToken: string | undefined
  readonly requestId: string
}

export interface UnlockAccountView {
  readonly userId: string
  readonly authStatus: 'ACTIVE' | 'LOCKED' | 'FROZEN'
  readonly unlockedBy: string
  readonly reasonCode: string
  readonly unlockedAt: string
}

const PASSWORD_RECOVERY_MESSAGE =
  'If an eligible account exists, a single-use recovery token has been dispatched.'

type RecoverySecondaryFactor =
  | { readonly kind: 'TOTP'; readonly code: string }
  | { readonly kind: 'BACKUP_CODE'; readonly code: string }

type VerifiedRecoveryFactor =
  | { readonly kind: 'TOTP'; readonly matchedStep: number }
  | { readonly kind: 'BACKUP_CODE'; readonly backupCodeId: string }

function resolveRecoverySecondaryFactor(command: {
  readonly totpCode?: string
  readonly backupCode?: string
}): RecoverySecondaryFactor {
  const totp =
    typeof command.totpCode === 'string' && command.totpCode.length > 0 ? command.totpCode : null
  const backup =
    typeof command.backupCode === 'string' && command.backupCode.length > 0
      ? command.backupCode
      : null

  if ((totp !== null) === (backup !== null)) {
    throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
  }

  if (totp !== null) {
    return { kind: 'TOTP', code: totp }
  }

  if (backup !== null) {
    return { kind: 'BACKUP_CODE', code: backup }
  }

  throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
}

@Injectable()
export class AuthRecoveryService {
  constructor(
    @Inject(AUTH_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AuthUnitOfWorkPort,
    @Inject(AUTH_REPOSITORY_TOKEN)
    private readonly repository: AuthRepositoryPort,
    @Inject(AUTH_EPHEMERAL_STORE_TOKEN)
    private readonly ephemeralStore: AuthEphemeralStorePort,
    @Inject(PASSWORD_HASHER_TOKEN)
    private readonly passwordHasher: PasswordHasherPort,
    @Inject(TOTP_PORT_TOKEN)
    private readonly totp: TotpPort,
    @Inject(FIELD_CRYPTO_TOKEN)
    private readonly fieldCrypto: FieldCryptoPort,
    @Inject(NOTIFICATION_DISPATCHER_TOKEN)
    private readonly notifications: NotificationDispatcherPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
    @Inject(STEP_UP_MFA_PORT_TOKEN)
    private readonly stepUpMfa: StepUpMfaPort,
  ) {}

  async requestPasswordRecovery(
    command: PasswordRecoveryRequestCommand,
  ): Promise<PasswordRecoveryRequestedView> {
    const normalizedEmail = command.email.trim().toLowerCase()
    const now = this.clock.now()
    const user = await this.repository.findUserByEmail(normalizedEmail)

    if (user !== null && user.authStatus !== UserAuthStatus.FROZEN) {
      // 256-bit cryptographic random token stored strictly as SHA-256 hex (SR-1.3).
      const rawToken = this.fieldCrypto.generateRandomHex(32)
      const resetTokenHash = this.fieldCrypto.sha256Hex(rawToken)
      const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS)

      await this.unitOfWork.run(async (tx) => {
        const tokenRecord = await this.repository.createRecoveryToken(tx, {
          userId: user.userId,
          resetTokenHash,
          purpose: RECOVERY_PURPOSE.PASSWORD_RESET,
          expiresAt,
        })
        await this.outboxWriter.append(tx, [
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_REQUESTED,
            aggregateType: 'user',
            aggregateId: user.userId,
            actorId: user.userId,
            role: user.role,
            resourceType: 'recovery_token',
            resourceId: tokenRecord.recoveryTokenId,
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: command.requestId,
            occurredAt: now,
          }),
        ])
      })

      await this.notifications.dispatchPasswordResetToken({
        userId: user.userId,
        email: user.email,
        resetToken: rawToken,
        expiresAt,
        requestId: command.requestId,
      })
    }

    return {
      accepted: true,
      message: PASSWORD_RECOVERY_MESSAGE,
      tokenTtlMinutes: RESET_TOKEN_TTL_MINUTES,
    }
  }

  async confirmPasswordRecovery(
    command: PasswordRecoveryConfirmCommand,
  ): Promise<PasswordRecoveryConfirmedView> {
    const now = this.clock.now()
    const tokenHash = this.fieldCrypto.sha256Hex(command.resetToken)
    const tokenRecord = await this.repository.findRecoveryTokenByHash(
      tokenHash,
      RECOVERY_PURPOSE.PASSWORD_RESET,
    )

    if (tokenRecord === null) {
      await this.#auditSimpleFailure({
        eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_FAILED,
        userId: null,
        role: null,
        resourceType: 'recovery_token',
        resourceId: null,
        reasonCode: ErrorCode.ERR_RECOVERY_TOKEN_INVALID,
        requestId: command.requestId,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    }

    const user = await this.repository.findUserById(tokenRecord.userId)
    if (user === null) {
      throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    }

    try {
      assertRecoveryEligible(user.authStatus, user.failedRecoveryCount)
    } catch (error) {
      const code = error instanceof DomainError ? error.code : ErrorCode.ERR_RECOVERY_TOKEN_INVALID
      await this.#auditSimpleFailure({
        eventType:
          code === ErrorCode.ERR_ACCOUNT_FROZEN
            ? AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_FAILED
            : AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED,
        userId: user.userId,
        role: user.role,
        resourceType: 'recovery_token',
        resourceId: tokenRecord.recoveryTokenId,
        reasonCode: code,
        requestId: command.requestId,
        occurredAt: now,
      })
      throw error
    }

    if (!isRecoveryTokenUsable(tokenRecord, now)) {
      await this.#recordPasswordRecoveryFailure(
        user.userId,
        tokenRecord.recoveryTokenId,
        ErrorCode.ERR_RECOVERY_TOKEN_INVALID,
        command.requestId,
        now,
      )
      throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    }

    const secondaryFactor = resolveRecoverySecondaryFactor(command)
    const verifiedFactor = await this.#verifyRecoverySecondaryFactor(
      user,
      tokenRecord.recoveryTokenId,
      secondaryFactor,
      command.requestId,
      now,
    )

    // Check last 5 passwords outside the DB row lock (BCrypt comparisons are CPU-heavy).
    const recentHashes = await this.repository.findRecentPasswordHashes(
      user.userId,
      PASSWORD_HISTORY_LIMIT,
    )
    const candidateHashes = [...new Set([user.passwordHash, ...recentHashes])].slice(
      0,
      PASSWORD_HISTORY_LIMIT,
    )
    for (const oldHash of candidateHashes) {
      if (await this.passwordHasher.compare(command.newPassword, oldHash)) {
        await this.#auditSimpleFailure({
          eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_FAILED,
          userId: user.userId,
          role: user.role,
          resourceType: 'user',
          resourceId: user.userId,
          reasonCode: ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED,
          requestId: command.requestId,
          occurredAt: now,
        })
        throw new DomainError(ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED)
      }
    }

    // Claim TOTP step only after password-reuse validation succeeds so rejected retries don't burn the step.
    if (verifiedFactor.kind === 'TOTP') {
      const claimed = await this.ephemeralStore.claimTotpStep(
        user.userId,
        verifiedFactor.matchedStep,
        TOTP_REPLAY_TTL_SECONDS,
      )
      if (!claimed) {
        const exceeded = await this.#recordPasswordRecoveryFailure(
          user.userId,
          tokenRecord.recoveryTokenId,
          ErrorCode.ERR_INVALID_CREDENTIALS,
          command.requestId,
          now,
        )
        throw new DomainError(
          exceeded ? ErrorCode.ERR_RECOVERY_TOKEN_INVALID : ErrorCode.ERR_INVALID_CREDENTIALS,
        )
      }
    }

    const matchedBackupCodeId =
      verifiedFactor.kind === 'BACKUP_CODE' ? verifiedFactor.backupCodeId : null

    const newPasswordHash = await this.passwordHasher.hash(command.newPassword)

    const revokedJtis = await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, user.userId)
      const lockedToken = await this.repository.findRecoveryTokenByHashForUpdate(
        tx,
        tokenHash,
        RECOVERY_PURPOSE.PASSWORD_RESET,
      )
      if (lockedUser === null || lockedToken === null) {
        throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      }

      assertRecoveryEligible(lockedUser.authStatus, lockedUser.failedRecoveryCount)
      if (!isRecoveryTokenUsable(lockedToken, now)) {
        throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      }

      const tokenMarked = await this.repository.markRecoveryTokenUsed(
        tx,
        lockedToken.recoveryTokenId,
        now,
      )
      if (!tokenMarked) {
        throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      }

      if (matchedBackupCodeId !== null) {
        const backupMarked = await this.repository.markBackupCodeUsed(tx, matchedBackupCodeId, now)
        if (!backupMarked) {
          throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
        }
      }

      const expiredLockout =
        lockedUser.authStatus === UserAuthStatus.LOCKED &&
        (lockedUser.lockedUntil === null || lockedUser.lockedUntil.getTime() <= now.getTime())

      await this.repository.updateUserAuthState(tx, {
        userId: lockedUser.userId,
        expectedVersion: lockedUser.version,
        passwordHash: newPasswordHash,
        ...(expiredLockout
          ? {
              authStatus: UserAuthStatus.ACTIVE,
              failedLoginCount: 0,
              firstFailedLoginAt: null,
              lockedUntil: null,
            }
          : {}),
        failedRecoveryCount: 0,
        updatedAt: now,
      })

      await this.repository.insertPasswordHistory(tx, lockedUser.userId, newPasswordHash)
      const jtis = await this.repository.revokeAllSessionsForUser(tx, lockedUser.userId, now)

      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RESET_COMPLETED,
          aggregateType: 'user',
          aggregateId: lockedUser.userId,
          actorId: lockedUser.userId,
          role: lockedUser.role,
          resourceType: 'user',
          resourceId: lockedUser.userId,
          outcome: 'SUCCESS',
          reasonCode: null,
          requestId: command.requestId,
          occurredAt: now,
          data: { sessionsRevokedCount: jtis.length },
        }),
      ])

      return jtis
    })

    await this.ephemeralStore.revokeAllUserSessions(user.userId, revokedJtis)

    return {
      status: 'PASSWORD_RESET_COMPLETED',
      sessionsRevoked: true,
      completedAt: now.toISOString(),
    }
  }

  async recoverMfa(command: MfaRecoveryCommand): Promise<MfaRecoveryCompletedView> {
    const normalizedEmail = command.email.trim().toLowerCase()
    const now = this.clock.now()
    const user = await this.repository.findUserByEmail(normalizedEmail)

    if (user === null) {
      await this.#auditSimpleFailure({
        eventType: AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_FAILED,
        userId: null,
        role: null,
        resourceType: 'user',
        resourceId: null,
        reasonCode: ErrorCode.ERR_RECOVERY_TOKEN_INVALID,
        requestId: command.requestId,
        occurredAt: now,
      })
      throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    }

    try {
      assertRecoveryEligible(user.authStatus, user.failedRecoveryCount)
    } catch (error) {
      const code = error instanceof DomainError ? error.code : ErrorCode.ERR_RECOVERY_TOKEN_INVALID
      await this.#auditSimpleFailure({
        eventType:
          code === ErrorCode.ERR_ACCOUNT_FROZEN
            ? AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_FAILED
            : AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED,
        userId: user.userId,
        role: user.role,
        resourceType: 'user',
        resourceId: user.userId,
        reasonCode: code,
        requestId: command.requestId,
        occurredAt: now,
      })
      throw error
    }

    const cooldownUntil = computeCooldownExpiry(now)
    const newSecret = this.totp.generateSecret()
    const newSecretEncrypted = this.fieldCrypto.encrypt(newSecret)

    const result = await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, user.userId)
      if (lockedUser === null) {
        throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      }

      assertRecoveryEligible(lockedUser.authStatus, lockedUser.failedRecoveryCount)

      let verified = false
      if (command.recoveryMethod === 'BACKUP_CODE' && command.backupCode !== undefined) {
        const backupHash = this.fieldCrypto.hmacBackupCode(command.backupCode)
        const backupRecord = await this.repository.findUnusedBackupCodeForUpdate(
          tx,
          lockedUser.userId,
          backupHash,
        )
        if (backupRecord !== null) {
          verified = await this.repository.markBackupCodeUsed(tx, backupRecord.backupCodeId, now)
        }
      } else if (
        command.recoveryMethod === 'STAFF_KYC_VERIFICATION' &&
        command.staffVerificationReference !== undefined
      ) {
        const refHash = this.fieldCrypto.sha256Hex(command.staffVerificationReference.trim())
        const kycToken = await this.repository.findRecoveryTokenByHashForUpdate(
          tx,
          refHash,
          RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY,
        )
        if (
          kycToken !== null &&
          kycToken.userId === lockedUser.userId &&
          isRecoveryTokenUsable(kycToken, now)
        ) {
          verified = await this.repository.markRecoveryTokenUsed(tx, kycToken.recoveryTokenId, now)
        }
      }

      if (!verified) {
        const nextFailureCount = lockedUser.failedRecoveryCount + 1
        await this.repository.updateUserAuthState(tx, {
          userId: lockedUser.userId,
          expectedVersion: lockedUser.version,
          failedRecoveryCount: nextFailureCount,
          updatedAt: now,
        })
        await this.outboxWriter.append(tx, [
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType:
              nextFailureCount >= MAX_RECOVERY_FAILED_ATTEMPTS
                ? AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED
                : AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_FAILED,
            aggregateType: 'user',
            aggregateId: lockedUser.userId,
            actorId: lockedUser.userId,
            role: lockedUser.role,
            resourceType: 'user',
            resourceId: lockedUser.userId,
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_RECOVERY_TOKEN_INVALID,
            requestId: command.requestId,
            occurredAt: now,
            data: { recoveryMethod: command.recoveryMethod },
          }),
        ])
        return { ok: false as const }
      }

      await this.repository.replaceActiveTotpFactor(tx, lockedUser.userId, newSecretEncrypted, now)
      await this.repository.updateUserAuthState(tx, {
        userId: lockedUser.userId,
        expectedVersion: lockedUser.version,
        mfaEnabled: true,
        recoveryCooldownUntil: cooldownUntil,
        failedRecoveryCount: 0,
        updatedAt: now,
      })

      const jtis = await this.repository.revokeAllSessionsForUser(tx, lockedUser.userId, now)
      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_COMPLETED,
          aggregateType: 'user',
          aggregateId: lockedUser.userId,
          actorId: lockedUser.userId,
          role: lockedUser.role,
          resourceType: 'user',
          resourceId: lockedUser.userId,
          outcome: 'SUCCESS',
          reasonCode: null,
          requestId: command.requestId,
          occurredAt: now,
          data: {
            recoveryMethod: command.recoveryMethod,
            recoveryCooldownUntil: cooldownUntil.toISOString(),
            dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
            sessionsRevokedCount: jtis.length,
          },
        }),
      ])

      return { ok: true as const, revokedJtis: jtis }
    })

    if (!result.ok) {
      throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    }

    await this.ephemeralStore.revokeAllUserSessions(user.userId, result.revokedJtis)
    await this.notifications.dispatchMfaRecoveryNotice({
      userId: user.userId,
      email: user.email,
      cooldownUntil,
      requestId: command.requestId,
    })

    return {
      status: 'MFA_RECOVERY_COMPLETED',
      sessionsRevoked: true,
      recoveryCooldownUntil: cooldownUntil.toISOString(),
      dailyOutboundCap: MFA_RECOVERY_DAILY_OUTBOUND_CAP,
      currency: DEFAULT_CURRENCY,
      completedAt: now.toISOString(),
      totpProvisioningUri: this.totp.buildProvisioningUri(newSecret, user.email),
    }
  }

  /**
   * Issues a single-use 15-minute staff KYC verification reference for `POST /auth/recover/mfa`
   * when `recoveryMethod === 'STAFF_KYC_VERIFICATION'`.
   */
  /**
   * Issues a single-use staff KYC MFA recovery reference (SR-1.4, UC-08). Requires a step-up
   * proof bound to `{ MFA_RECOVERY_REFERENCE, userId, reasonCode }` (ADR 0013) and refuses to
   * issue one for the actor's own login (four-eyes).
   */
  async issueStaffKycRecoveryReference(
    actor: AuthenticatedPrincipalContext,
    command: StaffKycReferenceCommand,
  ): Promise<StaffKycReferenceView> {
    if (actor.role !== Role.BANK_STAFF && actor.role !== Role.ADMIN_AUDITOR) {
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_ROLE)
    }
    if (actor.userId === command.userId) {
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    const now = this.clock.now()
    await this.stepUpMfa.verifyAndConsume({
      userId: actor.userId,
      role: actor.role,
      payload: {
        action: 'MFA_RECOVERY_REFERENCE',
        userId: command.userId,
        reasonCode: command.reasonCode,
      },
      token: command.stepUpToken,
      requestId: command.requestId,
    })

    const targetUser = await this.repository.findUserById(command.userId)
    if (targetUser === null) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    const reference = `KYC-CLR-${this.fieldCrypto.generateRandomHex(16).toUpperCase()}`
    const referenceHash = this.fieldCrypto.sha256Hex(reference)
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS)

    await this.unitOfWork.run(async (tx) => {
      const record = await this.repository.createRecoveryToken(tx, {
        userId: targetUser.userId,
        resetTokenHash: referenceHash,
        purpose: RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY,
        expiresAt,
      })
      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.STAFF_KYC_REFERENCE_ISSUED,
          aggregateType: 'user',
          aggregateId: targetUser.userId,
          actorId: actor.userId,
          role: actor.role,
          resourceType: 'recovery_token',
          resourceId: record.recoveryTokenId,
          outcome: 'SUCCESS',
          reasonCode: command.reasonCode,
          requestId: command.requestId,
          occurredAt: now,
          data: {
            complianceNote: command.complianceNote ?? null,
          },
        }),
      ])
    })

    return {
      userId: targetUser.userId,
      staffVerificationReference: reference,
      issuedBy: actor.userId,
      reasonCode: command.reasonCode,
      expiresAt: expiresAt.toISOString(),
    }
  }

  async unlockUserAccount(
    actor: AuthenticatedPrincipalContext,
    command: UnlockAccountCommand,
  ): Promise<UnlockAccountView> {
    if (actor.role !== Role.BANK_STAFF && actor.role !== Role.ADMIN_AUDITOR) {
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_ROLE)
    }

    const now = this.clock.now()
    await this.stepUpMfa.verifyAndConsume({
      userId: actor.userId,
      role: actor.role,
      payload: {
        action: 'ACCOUNT_UNLOCK',
        userId: command.userId,
        reasonCode: command.reasonCode,
      },
      token: command.stepUpToken,
      requestId: command.requestId,
    })

    const outcome = await this.unitOfWork.run(async (tx) => {
      const targetUser = await this.repository.findUserByIdForUpdate(tx, command.userId)
      if (targetUser === null) {
        return { kind: 'NOT_FOUND' as const }
      }
      if (targetUser.authStatus === UserAuthStatus.FROZEN) {
        await this.outboxWriter.append(tx, [
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType: AUTH_OUTBOX_EVENT_TYPE.UNLOCK_REJECTED_FROZEN,
            aggregateType: 'user',
            aggregateId: targetUser.userId,
            actorId: actor.userId,
            role: actor.role,
            resourceType: 'user',
            resourceId: targetUser.userId,
            outcome: 'FAILURE',
            reasonCode: command.reasonCode,
            requestId: command.requestId,
            occurredAt: now,
          }),
        ])
        return { kind: 'FROZEN' as const }
      }

      await this.repository.updateUserAuthState(tx, {
        userId: targetUser.userId,
        expectedVersion: targetUser.version,
        authStatus: UserAuthStatus.ACTIVE,
        failedLoginCount: 0,
        firstFailedLoginAt: null,
        lockedUntil: null,
        failedRecoveryCount: 0,
        updatedAt: now,
      })

      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_UNLOCKED,
          aggregateType: 'user',
          aggregateId: targetUser.userId,
          actorId: actor.userId,
          role: actor.role,
          resourceType: 'user',
          resourceId: targetUser.userId,
          outcome: 'SUCCESS',
          reasonCode: command.reasonCode,
          requestId: command.requestId,
          occurredAt: now,
          data: {
            complianceNote: command.complianceNote ?? null,
          },
        }),
      ])

      return { kind: 'UNLOCKED' as const, userId: targetUser.userId }
    })

    if (outcome.kind === 'NOT_FOUND') {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }
    if (outcome.kind === 'FROZEN') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }

    return {
      userId: outcome.userId,
      authStatus: UserAuthStatus.ACTIVE,
      unlockedBy: actor.userId,
      reasonCode: command.reasonCode,
      unlockedAt: now.toISOString(),
    }
  }

  async #verifyRecoverySecondaryFactor(
    user: AuthUserRecord,
    recoveryTokenId: string,
    secondaryFactor: RecoverySecondaryFactor,
    requestId: string,
    now: Date,
  ): Promise<VerifiedRecoveryFactor> {
    switch (secondaryFactor.kind) {
      case 'TOTP': {
        const factor = await this.repository.findActiveTotpFactor(user.userId)
        if (factor !== null && factor.isActive) {
          const secret = this.fieldCrypto.decrypt(factor.mfaSecretEncrypted)
          const check = this.totp.verifyCode(secret, secondaryFactor.code, now)
          if (check.valid && check.matchedStep !== null) {
            return { kind: 'TOTP', matchedStep: check.matchedStep }
          }
        }
        const exceeded = await this.#recordPasswordRecoveryFailure(
          user.userId,
          recoveryTokenId,
          ErrorCode.ERR_INVALID_CREDENTIALS,
          requestId,
          now,
        )
        throw new DomainError(
          exceeded ? ErrorCode.ERR_RECOVERY_TOKEN_INVALID : ErrorCode.ERR_INVALID_CREDENTIALS,
        )
      }
      case 'BACKUP_CODE': {
        const backupHash = this.fieldCrypto.hmacBackupCode(secondaryFactor.code)
        const backupRecord = await this.repository.findUnusedBackupCode(user.userId, backupHash)
        if (backupRecord === null) {
          await this.#recordPasswordRecoveryFailure(
            user.userId,
            recoveryTokenId,
            ErrorCode.ERR_RECOVERY_TOKEN_INVALID,
            requestId,
            now,
          )
          throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
        }
        return { kind: 'BACKUP_CODE', backupCodeId: backupRecord.backupCodeId }
      }
    }
  }

  async #recordPasswordRecoveryFailure(
    userId: string,
    recoveryTokenId: string,
    reasonCode: string,
    requestId: string,
    now: Date,
  ): Promise<boolean> {
    return this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, userId)
      const tokenAttempts = await this.repository.incrementRecoveryTokenFailures(
        tx,
        recoveryTokenId,
      )
      const nextUserFailures = (lockedUser?.failedRecoveryCount ?? 0) + 1
      if (lockedUser !== null) {
        await this.repository.updateUserAuthState(tx, {
          userId: lockedUser.userId,
          expectedVersion: lockedUser.version,
          failedRecoveryCount: nextUserFailures,
          updatedAt: now,
        })
      }

      const exceeded =
        tokenAttempts >= MAX_RECOVERY_FAILED_ATTEMPTS ||
        nextUserFailures >= MAX_RECOVERY_FAILED_ATTEMPTS

      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: exceeded
            ? AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED
            : AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_FAILED,
          aggregateType: 'user',
          aggregateId: userId,
          actorId: userId,
          role: lockedUser?.role ?? null,
          resourceType: 'recovery_token',
          resourceId: recoveryTokenId,
          outcome: 'FAILURE',
          reasonCode: exceeded ? ErrorCode.ERR_RECOVERY_TOKEN_INVALID : reasonCode,
          requestId,
          occurredAt: now,
          data: { tokenAttempts, userFailedRecoveryCount: nextUserFailures },
        }),
      ])

      return exceeded
    })
  }

  async #auditSimpleFailure(input: {
    readonly eventType: (typeof AUTH_OUTBOX_EVENT_TYPE)[keyof typeof AUTH_OUTBOX_EVENT_TYPE]
    readonly userId: string | null
    readonly role: RoleValue | null
    readonly resourceType: 'user' | 'recovery_token'
    readonly resourceId: string | null
    readonly reasonCode: string
    readonly requestId: string
    readonly occurredAt: Date
  }): Promise<void> {
    await this.unitOfWork.run((tx) =>
      this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: input.eventType,
          aggregateType: 'user',
          aggregateId: input.userId,
          actorId: input.userId,
          role: input.role,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          outcome: 'FAILURE',
          reasonCode: input.reasonCode,
          requestId: input.requestId,
          occurredAt: input.occurredAt,
        }),
      ]),
    )
  }
}
