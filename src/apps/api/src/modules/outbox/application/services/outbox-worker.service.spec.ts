import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { OutboxWorkerService } from '@/modules/outbox/application/services/outbox-worker.service.js'
import { OutboxPoisonPayloadError } from '@/modules/outbox/domain/outbox-envelope.js'

import type { Env } from '@/app/config/env.schema.js'
import type { AccountOverdraftSuspensionPort } from '@/modules/accounts/application/ports/account-overdraft-suspension.port.js'
import type {
  OutboxClaimAndAuditResult,
  OutboxNotificationPort,
  OutboxWorkerRepositoryPort,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OUTBOX_ID_1 = '22222222-2222-4222-8222-222222222221'
const OUTBOX_ID_2 = '22222222-2222-4222-8222-222222222222'
const EVENT_ID_1 = '33333333-3333-4333-8333-333333333331'
const EVENT_ID_2 = '33333333-3333-4333-8333-333333333332'

function createConfig(
  overrides: Partial<Record<keyof Env, unknown>> = {},
): ConfigService<Env, true> {
  const values: Record<string, unknown> = {
    OUTBOX_BATCH_SIZE: 50,
    OUTBOX_MAX_RETRIES: 5,
    ...overrides,
  }
  return {
    get: vi.fn((key: string) => values[key]),
  } as unknown as ConfigService<Env, true>
}

function createClock(iso = '2026-12-12T12:00:00.000Z'): ClockPort {
  const fixed = new Date(iso)
  return { now: () => fixed }
}

function createRepoMock(claims: OutboxClaimAndAuditResult[]): {
  readonly repo: OutboxWorkerRepositoryPort
  readonly markProcessed: ReturnType<typeof vi.fn>
  readonly scheduleRetry: ReturnType<typeof vi.fn>
  readonly markFailed: ReturnType<typeof vi.fn>
} {
  let index = 0
  const markProcessed = vi.fn().mockResolvedValue(undefined)
  const scheduleRetry = vi.fn().mockResolvedValue(true)
  const markFailed = vi.fn().mockResolvedValue(true)
  const repo: OutboxWorkerRepositoryPort = {
    appendAuditAndLeaseNextPending: vi.fn<
      OutboxWorkerRepositoryPort['appendAuditAndLeaseNextPending']
    >(async () => claims[index++] ?? { status: 'EMPTY' }),
    markProcessed,
    scheduleRetry,
    markFailed,
    listFailedEvents: vi.fn().mockResolvedValue([]),
    countFailedEvents: vi.fn().mockResolvedValue(0),
  }
  return { repo, markProcessed, scheduleRetry, markFailed }
}

describe('outbox worker service (ADR 0005)', () => {
  it('routes risk.overdraft_suspended to AccountOverdraftSuspensionPort and dispatches notifications', async () => {
    const suspendOverdraftForUser = vi.fn().mockResolvedValue(1)
    const suspensionPort: AccountOverdraftSuspensionPort = { suspendOverdraftForUser }
    const dispatch = vi.fn().mockResolvedValue(undefined)
    const notificationPort: OutboxNotificationPort = { dispatch }

    const { repo, markProcessed } = createRepoMock([
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'risk.overdraft_suspended',
        retryCount: 0,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_1,
            actorId: null,
            role: null,
            accountId: null,
            action: 'risk.overdraft_suspended',
            resourceType: 'risk_profile',
            resourceId: USER_ID,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
            requestId: 'job_risk_2026-12',
            occurredAt: '2026-12-12T12:00:00.000Z',
          },
          data: {
            userId: USER_ID,
            secretTokenShouldNotLeak: 'top-secret-pii',
          },
        },
      },
    ])

    const worker = new OutboxWorkerService(
      repo,
      notificationPort,
      createConfig(),
      suspensionPort,
      createClock(),
    )

    const result = await worker.processBatch()

    expect(result).toEqual({
      claimedCount: 1,
      processedCount: 1,
      retriedCount: 0,
      failedCount: 0,
      stoppedEarly: true,
    })
    expect(suspendOverdraftForUser).toHaveBeenCalledWith(
      USER_ID,
      new Date('2026-12-12T12:00:00.000Z'),
    )
    expect(dispatch).toHaveBeenCalledWith({
      eventId: EVENT_ID_1,
      eventType: 'risk.overdraft_suspended',
      recipientUserId: USER_ID,
      reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
      requestId: 'job_risk_2026-12',
      occurredAt: '2026-12-12T12:00:00.000Z',
    })
    expect(markProcessed).toHaveBeenCalledTimes(1)
  })

  it('transitions poison rows immediately to FAILED without logging payload or PII, then processes sibling', async () => {
    const loggerSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const dispatch = vi.fn().mockResolvedValue(undefined)
    const { repo, markFailed, markProcessed } = createRepoMock([
      {
        status: 'POISON',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'auth.login_failed',
        retryCount: 0,
        sqlState: '23514',
      },
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_2,
        eventId: EVENT_ID_2,
        eventType: 'account.frozen',
        retryCount: 0,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_2,
            actorId: USER_ID,
            role: 'BANK_STAFF',
            accountId: OUTBOX_ID_2,
            action: 'account.frozen',
            resourceType: 'account',
            resourceId: OUTBOX_ID_2,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: 'FRAUD_REVIEW',
            requestId: 'req_freeze_01',
            occurredAt: '2026-12-12T12:00:00.000Z',
          },
          data: { ownerUserId: USER_ID },
        },
      },
    ])

    const worker = new OutboxWorkerService(
      repo,
      { dispatch },
      createConfig(),
      null,
      createClock('2026-12-12T12:00:00.000Z'),
    )

    const result = await worker.processBatch(10)

    expect(result).toEqual({
      claimedCount: 2,
      processedCount: 1,
      retriedCount: 0,
      failedCount: 1,
      stoppedEarly: true,
    })
    expect(markFailed).toHaveBeenCalledWith(OUTBOX_ID_1, 0, 1, new Date('2026-12-12T12:00:00.000Z'))
    expect(markProcessed).toHaveBeenCalledWith(OUTBOX_ID_2, new Date('2026-12-12T12:00:00.000Z'))
    expect(loggerSpy).toHaveBeenCalledWith({
      eventId: EVENT_ID_1,
      eventType: 'auth.login_failed',
      sqlState: '23514',
      attemptCount: 1,
      message: 'Outbox event transitioned to FAILED',
    })
    loggerSpy.mockRestore()
  })

  it('schedules exponential backoff on transient consumer failures and marks FAILED once maxRetries is reached', async () => {
    const loggerSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const dispatch = vi.fn().mockRejectedValue(new Error('transient smtp error'))
    const { repo, scheduleRetry, markFailed } = createRepoMock([
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'auth.lockout',
        retryCount: 1,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_1,
            actorId: USER_ID,
            role: 'CUSTOMER',
            accountId: null,
            action: 'auth.lockout',
            resourceType: 'user',
            resourceId: USER_ID,
            amount: null,
            outcome: 'FAILURE',
            reasonCode: 'ERR_ACCOUNT_LOCKED',
            requestId: 'req_lock_01',
            occurredAt: '2026-12-12T12:00:00.000Z',
          },
          data: { userId: USER_ID },
        },
      },
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_2,
        eventId: EVENT_ID_2,
        eventType: 'auth.lockout',
        retryCount: 4,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_2,
            actorId: USER_ID,
            role: 'CUSTOMER',
            accountId: null,
            action: 'auth.lockout',
            resourceType: 'user',
            resourceId: USER_ID,
            amount: null,
            outcome: 'FAILURE',
            reasonCode: 'ERR_ACCOUNT_LOCKED',
            requestId: 'req_lock_02',
            occurredAt: '2026-12-12T12:00:00.000Z',
          },
          data: { userId: USER_ID },
        },
      },
    ])

    const worker = new OutboxWorkerService(
      repo,
      { dispatch },
      createConfig({ OUTBOX_MAX_RETRIES: 5 }),
      null,
      createClock('2026-12-12T12:00:00.000Z'),
    )

    const result = await worker.processBatch(5)

    expect(result).toEqual({
      claimedCount: 2,
      processedCount: 0,
      retriedCount: 1,
      failedCount: 1,
      stoppedEarly: true,
    })
    // Attempt 2 -> 2000ms * 2^(2-1) = 4000ms backoff
    expect(scheduleRetry).toHaveBeenCalledWith(
      OUTBOX_ID_1,
      1,
      2,
      new Date('2026-12-12T12:00:04.000Z'),
    )
    // Attempt 5 reaches OUTBOX_MAX_RETRIES=5 -> FAILED
    expect(markFailed).toHaveBeenCalledWith(OUTBOX_ID_2, 4, 5, new Date('2026-12-12T12:00:00.000Z'))
    expect(loggerSpy).toHaveBeenCalledTimes(1)
    loggerSpy.mockRestore()
  })

  it('marks poison consumer errors immediately FAILED', async () => {
    const loggerSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const suspensionPort: AccountOverdraftSuspensionPort = {
      suspendOverdraftForUser: vi.fn().mockRejectedValue(new OutboxPoisonPayloadError('bad user')),
    }
    const { repo, markFailed } = createRepoMock([
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'risk.overdraft_suspended',
        retryCount: 0,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_1,
            actorId: null,
            role: null,
            accountId: null,
            action: 'risk.overdraft_suspended',
            resourceType: 'risk_profile',
            resourceId: USER_ID,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
            requestId: 'job_risk',
            occurredAt: '2026-12-12T12:00:00.000Z',
          },
          data: { userId: 'not-a-uuid' },
        },
      },
    ])

    const worker = new OutboxWorkerService(
      repo,
      { dispatch: vi.fn().mockResolvedValue(undefined) },
      createConfig(),
      suspensionPort,
      createClock(),
    )

    const result = await worker.processBatch(1)
    expect(result.failedCount).toBe(1)
    expect(markFailed).toHaveBeenCalledTimes(1)
    loggerSpy.mockRestore()
  })

  it('guards against concurrent handlePollingTick and processBatch re-entrancy and catches unexpected errors', async () => {
    const loggerSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    let releaseFirstClaim!: () => void
    const firstClaimGate = new Promise<void>((resolve) => {
      releaseFirstClaim = resolve
    })

    const appendAuditAndLeaseNextPending = vi
      .fn<OutboxWorkerRepositoryPort['appendAuditAndLeaseNextPending']>()
      .mockImplementationOnce(async () => {
        await firstClaimGate
        return { status: 'EMPTY' }
      })

    const repo: OutboxWorkerRepositoryPort = {
      appendAuditAndLeaseNextPending,
      markProcessed: vi.fn().mockResolvedValue(undefined),
      scheduleRetry: vi.fn().mockResolvedValue(true),
      markFailed: vi.fn().mockResolvedValue(true),
      listFailedEvents: vi.fn().mockResolvedValue([{ outboxId: OUTBOX_ID_1 }]),
      countFailedEvents: vi.fn().mockResolvedValue(1),
    }

    const worker = new OutboxWorkerService(
      repo,
      { dispatch: vi.fn().mockResolvedValue(undefined) },
      createConfig(),
      null,
      createClock(),
    )

    const inFlight = worker.processBatch()
    const overlappingBatch = await worker.processBatch()
    await worker.handlePollingTick()
    expect(overlappingBatch).toEqual({
      claimedCount: 0,
      processedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      stoppedEarly: true,
    })

    releaseFirstClaim()
    const completed = await inFlight
    expect(completed.stoppedEarly).toBe(true)

    // Failing tick catches unexpected errors safely
    appendAuditAndLeaseNextPending.mockRejectedValueOnce(new Error('pool closed'))
    await worker.handlePollingTick()
    expect(loggerSpy).toHaveBeenCalledWith({
      errorName: 'Error',
      message: 'Outbox polling tick encountered an unexpected error',
    })

    // Expose operational FAILED queries
    await expect(worker.listFailedEvents(10)).resolves.toEqual([{ outboxId: OUTBOX_ID_1 }])
    await expect(worker.countFailedEvents()).resolves.toBe(1)

    loggerSpy.mockRestore()
  })

  it('handles RETRYABLE_ERROR claims and missing AccountOverdraftSuspensionPort with backoff', async () => {
    const { repo, scheduleRetry } = createRepoMock([
      {
        status: 'RETRYABLE_ERROR',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'payment.completed',
        retryCount: 0,
        sqlState: '55P03',
      },
      {
        status: 'READY_FOR_DISPATCH',
        outboxId: OUTBOX_ID_2,
        eventId: EVENT_ID_2,
        eventType: 'risk.overdraft_suspended',
        retryCount: 0,
        envelope: {
          schemaVersion: 1,
          audit: {
            eventId: EVENT_ID_2,
            actorId: null,
            role: null,
            accountId: null,
            action: 'risk.overdraft_suspended',
            resourceType: 'risk_profile',
            resourceId: USER_ID,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: 'req_risk_no_port',
            occurredAt: new Date('2026-12-12T12:00:00.000Z'),
          },
          data: { userId: USER_ID },
        },
      },
    ])

    const worker = new OutboxWorkerService(
      repo,
      { dispatch: vi.fn().mockResolvedValue(undefined) },
      createConfig(),
      null,
      createClock('2026-12-12T12:00:00.000Z'),
    )

    const result = await worker.processBatch(5)
    expect(result).toEqual({
      claimedCount: 2,
      processedCount: 0,
      retriedCount: 2,
      failedCount: 0,
      stoppedEarly: true,
    })
    expect(scheduleRetry).toHaveBeenCalledTimes(2)
  })

  it('does not burn retryCount on 55P03 LOCK_CONTENTION and suppresses duplicate FAILED log when markFailed returns false', async () => {
    const loggerSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const { repo, scheduleRetry, markFailed } = createRepoMock([
      {
        status: 'LOCK_CONTENTION',
        outboxId: OUTBOX_ID_1,
        eventId: EVENT_ID_1,
        eventType: 'payment.completed',
        retryCount: 4,
        sqlState: '55P03',
      },
      {
        status: 'POISON',
        outboxId: OUTBOX_ID_2,
        eventId: EVENT_ID_2,
        eventType: 'auth.bad_role',
        retryCount: 0,
        sqlState: '23514',
      },
    ])
    markFailed.mockResolvedValueOnce(false)

    const worker = new OutboxWorkerService(
      repo,
      { dispatch: vi.fn().mockResolvedValue(undefined) },
      createConfig({ OUTBOX_MAX_RETRIES: 5 }),
      null,
      createClock('2026-12-12T12:00:00.000Z'),
    )

    const result = await worker.processBatch(5)
    expect(result).toEqual({
      claimedCount: 2,
      processedCount: 0,
      retriedCount: 1,
      failedCount: 1,
      stoppedEarly: true,
    })
    // retryCount remains 4 (not incremented to 5 / FAILED)
    expect(scheduleRetry).toHaveBeenCalledWith(
      OUTBOX_ID_1,
      4,
      4,
      new Date('2026-12-12T12:00:02.000Z'),
    )
    // Suppresses duplicate error log when concurrent worker already transitioned row to FAILED
    expect(loggerSpy).not.toHaveBeenCalled()
    loggerSpy.mockRestore()
  })
})
