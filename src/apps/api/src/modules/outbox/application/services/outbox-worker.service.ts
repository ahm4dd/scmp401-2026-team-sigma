import { Inject, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Interval } from '@nestjs/schedule'

import { ACCOUNT_OVERDRAFT_SUSPENSION_PORT_TOKEN } from '@/modules/accounts/application/ports/account-overdraft-suspension.port.js'
import {
  OUTBOX_NOTIFICATION_PORT_TOKEN,
  OUTBOX_WORKER_REPOSITORY_PORT_TOKEN,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'
import { OutboxPoisonPayloadError } from '@/modules/outbox/domain/outbox-envelope.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'

import type { Env } from '@/app/config/env.schema.js'
import type { AccountOverdraftSuspensionPort } from '@/modules/accounts/application/ports/account-overdraft-suspension.port.js'
import type {
  FailedOutboxEventRecord,
  OutboxBatchResult,
  OutboxNotificationPort,
  OutboxWorkerRepositoryPort,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'
import type { ParsedOutboxWorkerEnvelope } from '@/modules/outbox/domain/outbox-envelope.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'

const POLLING_INTERVAL_MS = 2000
const CONSUMER_LEASE_MS = 30_000
const BASE_RETRY_BACKOFF_MS = 2000
const MAX_RETRY_BACKOFF_MS = 60_000
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

const NOTIFICATION_EVENT_TYPES: ReadonlySet<string> = new Set([
  'auth.lockout',
  'auth.account_locked',
  'auth.password_reset',
  'auth.password_reset_completed',
  'auth.mfa_recovery',
  'auth.mfa_recovery_completed',
  'account.frozen',
  'account.unfrozen',
  'risk.overdraft_suspended',
])

function readUuidValue(value: unknown): string | null {
  return typeof value === 'string' && UUID_REGEX.test(value) ? value : null
}

function computeBackoffMs(attemptCount: number): number {
  const exponent = Math.max(0, attemptCount - 1)
  return Math.min(BASE_RETRY_BACKOFF_MS * 2 ** exponent, MAX_RETRY_BACKOFF_MS)
}

/**
 * Transactional Outbox Polling Worker & Audit Hash-Chain Dispatcher (DR-4, ADR 0005).
 *
 * Scheduled every 2 seconds in runtime environments (`ScheduleModule.forRoot()` disabled in
 * tests) and deterministically invokable via `processBatch(batchSize?)`.
 */
@Injectable()
export class OutboxWorkerService {
  readonly #logger = new Logger(OutboxWorkerService.name)
  readonly #accountOverdraftSuspensionPort: AccountOverdraftSuspensionPort | null
  readonly #clock: ClockPort
  #isRunning = false

  constructor(
    @Inject(OUTBOX_WORKER_REPOSITORY_PORT_TOKEN)
    private readonly repository: OutboxWorkerRepositoryPort,
    @Inject(OUTBOX_NOTIFICATION_PORT_TOKEN)
    private readonly notificationPort: OutboxNotificationPort,
    private readonly config: ConfigService<Env, true>,
    @Inject(ACCOUNT_OVERDRAFT_SUSPENSION_PORT_TOKEN)
    accountOverdraftSuspensionPort: AccountOverdraftSuspensionPort | null = null,
    @Inject(CLOCK_PORT_TOKEN)
    clock: ClockPort = systemClock,
  ) {
    this.#accountOverdraftSuspensionPort = accountOverdraftSuspensionPort
    this.#clock = clock
  }

  @Interval(POLLING_INTERVAL_MS)
  async handlePollingTick(): Promise<void> {
    if (this.#isRunning) {
      return
    }
    try {
      await this.processBatch()
    } catch (error) {
      this.#logger.error({
        errorName: error instanceof Error ? error.name : 'UnknownError',
        message: 'Outbox polling tick encountered an unexpected error',
      })
    }
  }

  async processBatch(batchSize?: number): Promise<OutboxBatchResult> {
    if (this.#isRunning) {
      return {
        claimedCount: 0,
        processedCount: 0,
        retriedCount: 0,
        failedCount: 0,
        stoppedEarly: true,
      }
    }

    const effectiveBatchSize = Math.max(
      1,
      batchSize ?? this.config.get('OUTBOX_BATCH_SIZE', { infer: true }),
    )
    const maxRetries = Math.max(1, this.config.get('OUTBOX_MAX_RETRIES', { infer: true }))

    this.#isRunning = true
    try {
      return await this.#runBatchSteps(effectiveBatchSize, maxRetries, {
        claimedCount: 0,
        processedCount: 0,
        retriedCount: 0,
        failedCount: 0,
        stoppedEarly: false,
      })
    } finally {
      this.#isRunning = false
    }
  }

  async listFailedEvents(limit?: number): Promise<readonly FailedOutboxEventRecord[]> {
    return this.repository.listFailedEvents(limit)
  }

  async countFailedEvents(): Promise<number> {
    return this.repository.countFailedEvents()
  }

  async #runBatchSteps(
    remaining: number,
    maxRetries: number,
    acc: OutboxBatchResult,
  ): Promise<OutboxBatchResult> {
    if (remaining <= 0) {
      return acc
    }

    const outcome = await this.#processOneEvent(maxRetries)
    if (outcome === 'empty') {
      return { ...acc, stoppedEarly: true }
    }

    const nextAcc: OutboxBatchResult = {
      claimedCount: acc.claimedCount + 1,
      processedCount: acc.processedCount + (outcome === 'processed' ? 1 : 0),
      retriedCount: acc.retriedCount + (outcome === 'retried' ? 1 : 0),
      failedCount: acc.failedCount + (outcome === 'failed' ? 1 : 0),
      stoppedEarly: false,
    }

    return this.#runBatchSteps(remaining - 1, maxRetries, nextAcc)
  }

  async #processOneEvent(
    maxRetries: number,
  ): Promise<'empty' | 'processed' | 'retried' | 'failed'> {
    const now = this.#clock.now()
    const claim = await this.repository.appendAuditAndLeaseNextPending(now, CONSUMER_LEASE_MS)

    if (claim.status === 'EMPTY') {
      return 'empty'
    }

    if (claim.status === 'POISON') {
      const attemptCount = claim.retryCount + 1
      const transitioned = await this.repository.markFailed(
        claim.outboxId,
        claim.retryCount,
        attemptCount,
        now,
      )
      if (transitioned) {
        this.#logFailedTransition(claim.eventId, claim.eventType, claim.sqlState, attemptCount)
      }
      return 'failed'
    }

    if (claim.status === 'LOCK_CONTENTION') {
      const nextRetryAt = new Date(now.getTime() + BASE_RETRY_BACKOFF_MS)
      await this.repository.scheduleRetry(
        claim.outboxId,
        claim.retryCount,
        claim.retryCount,
        nextRetryAt,
      )
      return 'retried'
    }

    if (claim.status === 'RETRYABLE_ERROR') {
      return this.#handleRetryableFailure(
        claim.outboxId,
        claim.eventId,
        claim.eventType,
        claim.retryCount,
        claim.sqlState,
        maxRetries,
        now,
      )
    }

    try {
      await this.#dispatchConsumers(claim.eventId, claim.eventType, claim.envelope)
      await this.repository.markProcessed(claim.outboxId, this.#clock.now())
      return 'processed'
    } catch (error) {
      const failureTime = this.#clock.now()
      const errorCode = error instanceof DomainError ? error.code : null
      const attemptCount = claim.retryCount + 1

      if (error instanceof OutboxPoisonPayloadError) {
        const transitioned = await this.repository.markFailed(
          claim.outboxId,
          claim.retryCount,
          attemptCount,
          failureTime,
        )
        if (transitioned) {
          this.#logFailedTransition(claim.eventId, claim.eventType, errorCode, attemptCount)
        }
        return 'failed'
      }

      return this.#handleRetryableFailure(
        claim.outboxId,
        claim.eventId,
        claim.eventType,
        claim.retryCount,
        errorCode,
        maxRetries,
        failureTime,
      )
    }
  }

  async #handleRetryableFailure(
    outboxId: string,
    eventId: string,
    eventType: string,
    currentRetryCount: number,
    sqlState: string | null,
    maxRetries: number,
    now: Date,
  ): Promise<'retried' | 'failed'> {
    const attemptCount = currentRetryCount + 1
    if (attemptCount >= maxRetries) {
      const transitioned = await this.repository.markFailed(
        outboxId,
        currentRetryCount,
        attemptCount,
        now,
      )
      if (transitioned) {
        this.#logFailedTransition(eventId, eventType, sqlState, attemptCount)
      }
      return 'failed'
    }

    const nextRetryAt = new Date(now.getTime() + computeBackoffMs(attemptCount))
    await this.repository.scheduleRetry(outboxId, currentRetryCount, attemptCount, nextRetryAt)
    return 'retried'
  }

  async #dispatchConsumers(
    eventId: string,
    eventType: string,
    envelope: ParsedOutboxWorkerEnvelope,
  ): Promise<void> {
    if (eventType === 'risk.overdraft_suspended') {
      const userId = readUuidValue(envelope.data['userId'])
      if (!userId) {
        throw new OutboxPoisonPayloadError('risk.overdraft_suspended requires a valid data.userId.')
      }
      if (!this.#accountOverdraftSuspensionPort) {
        throw new Error('AccountOverdraftSuspensionPort is not registered.')
      }
      await this.#accountOverdraftSuspensionPort.suspendOverdraftForUser(
        userId,
        new Date(envelope.audit.occurredAt),
      )
    }

    if (NOTIFICATION_EVENT_TYPES.has(eventType)) {
      const recipientUserId =
        readUuidValue(envelope.data['ownerUserId']) ??
        readUuidValue(envelope.data['userId']) ??
        envelope.audit.actorId

      await this.notificationPort.dispatch({
        eventId,
        eventType,
        recipientUserId,
        reasonCode: envelope.audit.reasonCode,
        requestId: envelope.audit.requestId,
        occurredAt:
          typeof envelope.audit.occurredAt === 'string'
            ? envelope.audit.occurredAt
            : envelope.audit.occurredAt.toISOString(),
      })
    }
  }

  #logFailedTransition(
    eventId: string,
    eventType: string,
    sqlState: string | null,
    attemptCount: number,
  ): void {
    // Log pseudonymous operational fields only; never emit payload or PII (ADR 0005, §3.8).
    this.#logger.error({
      eventId,
      eventType,
      sqlState: sqlState ?? 'NONE',
      attemptCount,
      message: 'Outbox event transitioned to FAILED',
    })
  }
}
