import { Inject, Injectable } from '@nestjs/common'

import { AUTH_EPHEMERAL_STORE_TOKEN } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import { AUTH_REPOSITORY_TOKEN } from '@/modules/auth/application/ports/auth-repository.port.js'
import { AUTH_UNIT_OF_WORK_TOKEN } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  AUTH_OUTBOX_EVENT_TYPE,
  toAuthOutboxMessage,
  toStepUpIssuedOutboxMessage,
} from '@/modules/auth/application/services/auth-outbox.mapper.js'
import {
  STEP_UP_TTL_SECONDS,
  TOTP_REPLAY_TTL_SECONDS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import {
  applyFailedAuthAttempt,
  evaluateLoginGate,
} from '@/modules/auth/domain/policies/lockout.policy.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthEphemeralStorePort } from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type { AuthRepositoryPort } from '@/modules/auth/application/ports/auth-repository.port.js'
import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { NotificationDispatcherPort } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type {
  StepUpActionValue,
  StepUpMfaPort,
  StepUpPayload,
  VerifyStepUpInput,
} from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { AuthenticatedPrincipalContext } from '@/modules/auth/application/services/auth.service.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'

export interface RequestStepUpCommand {
  readonly totpCode: string
  readonly payload: StepUpPayload
  readonly requestId: string
}

export interface StepUpIssuedView {
  readonly stepUpToken: string
  readonly action: StepUpActionValue
  readonly expiresAt: string
}

@Injectable()
export class StepUpMfaService implements StepUpMfaPort {
  constructor(
    @Inject(AUTH_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AuthUnitOfWorkPort,
    @Inject(AUTH_REPOSITORY_TOKEN)
    private readonly repository: AuthRepositoryPort,
    @Inject(AUTH_EPHEMERAL_STORE_TOKEN)
    private readonly ephemeralStore: AuthEphemeralStorePort,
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
  ) {}

  async requestStepUp(
    principal: AuthenticatedPrincipalContext,
    command: RequestStepUpCommand,
  ): Promise<StepUpIssuedView> {
    const now = this.clock.now()
    const { payload } = command

    if (
      (payload.action === 'ACCOUNT_FREEZE' || payload.action === 'ACCOUNT_UNLOCK') &&
      principal.role === Role.CUSTOMER
    ) {
      await this.unitOfWork.run((tx) =>
        this.outboxWriter.append(tx, [
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType: AUTH_OUTBOX_EVENT_TYPE.FORBIDDEN_ROLE,
            aggregateType: 'user',
            aggregateId: principal.userId,
            actorId: principal.userId,
            role: principal.role,
            resourceType: 'user',
            resourceId: principal.userId,
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_FORBIDDEN_ROLE,
            requestId: command.requestId,
            occurredAt: now,
          }),
        ]),
      )
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_ROLE)
    }

    const user = await this.repository.findUserById(principal.userId)
    if (user === null) {
      throw new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    const gate = evaluateLoginGate(user, now)
    if (gate.status === 'FROZEN') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
    }
    if (gate.status === 'LOCKED') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: gate.retryAfterSeconds,
      })
    }

    const factor = await this.repository.findActiveTotpFactor(user.userId)
    let totpValid = false
    if (factor !== null && factor.isActive) {
      const secret = this.fieldCrypto.decrypt(factor.mfaSecretEncrypted)
      const check = this.totp.verifyCode(secret, command.totpCode, now)
      if (check.valid && check.matchedStep !== null) {
        totpValid = await this.ephemeralStore.claimTotpStep(
          user.userId,
          check.matchedStep,
          TOTP_REPLAY_TTL_SECONDS,
        )
      }
    }

    if (!totpValid) {
      await this.#recordFailedStepUpTotp(user.userId, command.requestId, now)
    }

    const payloadHash = this.fieldCrypto.canonicalStepUpPayloadHash(payload)
    const stepUpToken = `stp_${this.fieldCrypto.generateRandomHex(24)}`
    const tokenHash = this.fieldCrypto.sha256Hex(stepUpToken)
    const expiresAtDate = new Date(now.getTime() + STEP_UP_TTL_SECONDS * 1000)
    const expiresAt = expiresAtDate.toISOString()

    await this.ephemeralStore.setStepUpProof(
      tokenHash,
      {
        userId: user.userId,
        action: payload.action,
        payloadHash,
        expiresAt,
      },
      STEP_UP_TTL_SECONDS,
    )

    await this.unitOfWork.run((tx) =>
      this.outboxWriter.append(tx, [
        toStepUpIssuedOutboxMessage({
          eventId: this.idGenerator.nextId(),
          userId: user.userId,
          role: user.role,
          action: payload.action,
          expiresAt: expiresAtDate,
          requestId: command.requestId,
          occurredAt: now,
        }),
      ]),
    )

    return {
      stepUpToken,
      action: payload.action,
      expiresAt,
    }
  }

  async verifyAndConsume(input: VerifyStepUpInput): Promise<void> {
    const now = this.clock.now()
    const rawToken = input.token?.trim()
    if (!rawToken) {
      await this.#auditStepUpFailure(input, now)
      throw new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
    }

    const tokenHash = this.fieldCrypto.sha256Hex(rawToken)
    const payloadHash = this.fieldCrypto.canonicalStepUpPayloadHash(input.payload)
    const consumed = await this.ephemeralStore.verifyAndConsumeStepUpProof(tokenHash, {
      userId: input.userId,
      action: input.payload.action,
      payloadHash,
    })

    if (!consumed) {
      await this.#auditStepUpFailure(input, now)
      throw new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
    }
  }

  async #auditStepUpFailure(input: VerifyStepUpInput, now: Date): Promise<void> {
    await this.unitOfWork.run((tx) =>
      this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: AUTH_OUTBOX_EVENT_TYPE.STEP_UP_FAILED,
          aggregateType: 'user',
          aggregateId: input.userId,
          actorId: input.userId,
          role: input.role ?? null,
          resourceType: 'user',
          resourceId: input.userId,
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_STEP_UP_MFA_REQUIRED,
          requestId: input.requestId,
          occurredAt: now,
          data: { action: input.payload.action },
        }),
      ]),
    )
  }

  async #recordFailedStepUpTotp(userId: string, requestId: string, now: Date): Promise<never> {
    const outcome = await this.unitOfWork.run(async (tx) => {
      const lockedUser = await this.repository.findUserByIdForUpdate(tx, userId)
      if (lockedUser === null) {
        throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
      }

      const gate = evaluateLoginGate(lockedUser, now)
      if (gate.status === 'FROZEN') {
        throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
      }
      if (gate.status === 'LOCKED') {
        return { kind: 'LOCKED' as const, retryAfterSeconds: gate.retryAfterSeconds }
      }

      const baseline =
        gate.status === 'AUTO_UNLOCK'
          ? {
              authStatus: UserAuthStatus.ACTIVE,
              failedLoginCount: 0,
              firstFailedLoginAt: null,
              lockedUntil: null,
            }
          : lockedUser

      const attempt = applyFailedAuthAttempt(baseline, now)
      await this.repository.updateUserAuthState(tx, {
        userId: lockedUser.userId,
        expectedVersion: lockedUser.version,
        authStatus: attempt.authStatus,
        failedLoginCount: attempt.failedLoginCount,
        firstFailedLoginAt: attempt.firstFailedLoginAt,
        lockedUntil: attempt.lockedUntil,
        updatedAt: now,
      })

      let revokedJtis: readonly string[] = []
      if (attempt.triggeredLockout) {
        revokedJtis = await this.repository.revokeAllSessionsForUser(tx, lockedUser.userId, now)
      }

      await this.outboxWriter.append(tx, [
        toAuthOutboxMessage({
          eventId: this.idGenerator.nextId(),
          eventType: attempt.triggeredLockout
            ? AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_LOCKED
            : AUTH_OUTBOX_EVENT_TYPE.STEP_UP_FAILED,
          aggregateType: 'user',
          aggregateId: lockedUser.userId,
          actorId: lockedUser.userId,
          role: lockedUser.role,
          resourceType: 'user',
          resourceId: lockedUser.userId,
          outcome: 'FAILURE',
          reasonCode: attempt.triggeredLockout
            ? ErrorCode.ERR_ACCOUNT_LOCKED
            : ErrorCode.ERR_INVALID_CREDENTIALS,
          requestId,
          occurredAt: now,
        }),
      ])

      return {
        kind: attempt.triggeredLockout ? ('TRIGGERED_LOCKOUT' as const) : ('INVALID' as const),
        email: lockedUser.email,
        lockedUntil: attempt.lockedUntil,
        retryAfterSeconds: attempt.retryAfterSeconds ?? 900,
        revokedJtis,
      }
    })

    if (outcome.kind === 'LOCKED') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }

    if (outcome.kind === 'TRIGGERED_LOCKOUT') {
      await this.ephemeralStore.revokeAllUserSessions(userId, outcome.revokedJtis)
      if (outcome.lockedUntil !== null) {
        await this.notifications.dispatchLockoutNotice({
          userId,
          email: outcome.email,
          lockedUntil: outcome.lockedUntil,
          requestId,
        })
      }
      throw new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, {
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }

    throw new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS)
  }
}
