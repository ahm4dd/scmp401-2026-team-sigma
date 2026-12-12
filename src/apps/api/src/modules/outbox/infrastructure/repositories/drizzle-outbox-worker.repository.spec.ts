import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { AUDIT_CHAIN_GENESIS_PREV_HASH } from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import { DrizzleOutboxWorkerRepository } from '@/modules/outbox/infrastructure/repositories/drizzle-outbox-worker.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'

const OUTBOX_ID = '11111111-1111-4111-8111-111111111111'
const EVENT_ID = '22222222-2222-4222-8222-222222222222'
const USER_ID = '33333333-3333-4333-8333-333333333333'
const NOW = new Date('2026-12-12T10:00:00.000Z')

const VALID_PAYLOAD = {
  schemaVersion: 1,
  audit: {
    actorId: USER_ID,
    role: 'CUSTOMER',
    accountId: null,
    action: 'auth.login_succeeded',
    resourceType: 'user',
    resourceId: USER_ID,
    amount: null,
    outcome: 'SUCCESS',
    reasonCode: null,
    requestId: 'req_001',
    occurredAt: '2026-12-12T10:00:00.000Z',
  },
  data: { userId: USER_ID },
}

function createConfig(lockTimeoutMs = 2000): ConfigService {
  return { getOrThrow: vi.fn().mockReturnValue(lockTimeoutMs) } as unknown as ConfigService
}

describe('drizzle outbox worker repository (ADR 0005)', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null', async () => {
    const repo = new DrizzleOutboxWorkerRepository(null, createConfig())
    await expect(repo.appendAuditAndLeaseNextPending(NOW, 30_000)).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('returns EMPTY when no PENDING eligible rows exist', async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                for: vi.fn().mockResolvedValue([]),
              }),
            }),
          }),
        }),
      }),
    }
    const db = {
      transaction: vi.fn(async (cb: (e: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleOutboxWorkerRepository(db, createConfig())
    await expect(repo.appendAuditAndLeaseNextPending(NOW, 30_000)).resolves.toEqual({
      status: 'EMPTY',
    })
  })

  it('claims pending row, links audit hash chain onto genesis fallback, inserts audit row, and leases', async () => {
    const claimedRow = {
      outboxId: OUTBOX_ID,
      eventId: EVENT_ID,
      eventType: 'auth.login_succeeded',
      payload: VALID_PAYLOAD,
      retryCount: 0,
    }
    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined)
    const insertValues = vi.fn().mockReturnValue({ onConflictDoNothing })
    const leaseWhere = vi.fn().mockResolvedValue(undefined)

    const selectMock = vi
      .fn()
      // 1. Claim outbox row
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                for: vi.fn().mockResolvedValue([claimedRow]),
              }),
            }),
          }),
        }),
      })
      // 2. Existing audit check -> []
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      })
      // 3. Chain head -> empty (genesis fallback)
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      })

    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: selectMock,
      insert: vi.fn().mockReturnValue({ values: insertValues }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({ where: leaseWhere }),
      }),
    }
    const db = {
      transaction: vi.fn(async (cb: (e: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleOutboxWorkerRepository(db, createConfig())
    const result = await repo.appendAuditAndLeaseNextPending(NOW, 30_000)

    expect(result).toMatchObject({
      status: 'READY_FOR_DISPATCH',
      outboxId: OUTBOX_ID,
      eventId: EVENT_ID,
      eventType: 'auth.login_succeeded',
      retryCount: 0,
    })
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: EVENT_ID,
        prevHash: AUDIT_CHAIN_GENESIS_PREV_HASH,
        entryHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
      }),
    )
    expect(leaseWhere).toHaveBeenCalledTimes(1)
  })

  it('skips inserting audit_logs when event_id already exists idempotently', async () => {
    const claimedRow = {
      outboxId: OUTBOX_ID,
      eventId: EVENT_ID,
      eventType: 'auth.login_succeeded',
      payload: VALID_PAYLOAD,
      retryCount: 1,
    }
    const insertMock = vi.fn()
    const selectMock = vi
      .fn()
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                for: vi.fn().mockResolvedValue([claimedRow]),
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ auditId: 'already-present' }]),
          }),
        }),
      })

    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: selectMock,
      insert: insertMock,
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
      }),
    }
    const db = {
      transaction: vi.fn(async (cb: (e: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleOutboxWorkerRepository(db, createConfig())
    const result = await repo.appendAuditAndLeaseNextPending(NOW, 30_000)
    expect(result.status).toBe('READY_FOR_DISPATCH')
    expect(insertMock).not.toHaveBeenCalled()
  })

  it('classifies broken payload and PG 22xxx/23xxx as POISON, 55P03 as LOCK_CONTENTION, and 08xxx as RETRYABLE_ERROR', async () => {
    const makeClaimDb = (rowPayload: unknown, insertError?: unknown) => {
      const selectMock = vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockReturnValue({
                  for: vi.fn().mockResolvedValue([
                    {
                      outboxId: OUTBOX_ID,
                      eventId: EVENT_ID,
                      eventType: 'test.event',
                      payload: rowPayload,
                      retryCount: 0,
                    },
                  ]),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ entryHash: 'a'.repeat(64) }]),
            }),
          }),
        })

      const tx = {
        execute: vi.fn().mockResolvedValue(undefined),
        select: selectMock,
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnValue({
            onConflictDoNothing: vi.fn().mockRejectedValue(insertError),
          }),
        }),
      }
      return {
        transaction: vi.fn(async (cb: (e: typeof tx) => Promise<unknown>) => cb(tx)),
      } as unknown as DrizzleExecutor
    }

    const repoMalformed = new DrizzleOutboxWorkerRepository(
      makeClaimDb({ bad: true }),
      createConfig(),
    )
    await expect(repoMalformed.appendAuditAndLeaseNextPending(NOW, 30_000)).resolves.toEqual({
      status: 'POISON',
      outboxId: OUTBOX_ID,
      eventId: EVENT_ID,
      eventType: 'test.event',
      retryCount: 0,
      sqlState: null,
    })

    const repoSqlPoison = new DrizzleOutboxWorkerRepository(
      makeClaimDb(VALID_PAYLOAD, { code: '23514', constraint: 'chk_audit_logs_role_valid' }),
      createConfig(),
    )
    await expect(repoSqlPoison.appendAuditAndLeaseNextPending(NOW, 30_000)).resolves.toMatchObject({
      status: 'POISON',
      sqlState: '23514',
    })

    const repoContention = new DrizzleOutboxWorkerRepository(
      makeClaimDb(VALID_PAYLOAD, { code: '55P03' }),
      createConfig(),
    )
    await expect(repoContention.appendAuditAndLeaseNextPending(NOW, 30_000)).resolves.toMatchObject(
      {
        status: 'LOCK_CONTENTION',
        sqlState: '55P03',
      },
    )

    const repoRetryable = new DrizzleOutboxWorkerRepository(
      makeClaimDb(VALID_PAYLOAD, { code: '08006' }),
      createConfig(),
    )
    await expect(repoRetryable.appendAuditAndLeaseNextPending(NOW, 30_000)).resolves.toMatchObject({
      status: 'RETRYABLE_ERROR',
      sqlState: '08006',
    })
  })

  it('supports markProcessed, guarded scheduleRetry/markFailed, listFailedEvents, countFailedEvents, and wraps DB errors', async () => {
    const returningMock = vi
      .fn()
      .mockResolvedValueOnce([{ outboxId: OUTBOX_ID }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ outboxId: OUTBOX_ID }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('mark failed boom'))
    const updateWhere = vi
      .fn()
      .mockResolvedValueOnce(undefined) // markProcessed ok
      .mockReturnValue({ returning: returningMock })
    const selectList = vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ outboxId: OUTBOX_ID, eventId: EVENT_ID }]),
          }),
        }),
      }),
    })
    const selectCount = vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([{ count: 3 }]),
      }),
    })
    const selectCountErr = vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockRejectedValue(new Error('count fail')),
      }),
    })

    const db = {
      update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where: updateWhere }) }),
      select: vi
        .fn()
        .mockImplementationOnce(selectList)
        .mockImplementationOnce(selectCount)
        .mockImplementationOnce(selectCountErr),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleOutboxWorkerRepository(db, createConfig())
    await repo.markProcessed(OUTBOX_ID, NOW)
    await expect(repo.scheduleRetry(OUTBOX_ID, 1, 2, NOW)).resolves.toBe(true)
    await expect(repo.scheduleRetry(OUTBOX_ID, 1, 2, NOW)).resolves.toBe(false)
    await expect(repo.markFailed(OUTBOX_ID, 4, 5, NOW)).resolves.toBe(true)
    await expect(repo.markFailed(OUTBOX_ID, 4, 5, NOW)).resolves.toBe(false)
    await expect(repo.markFailed(OUTBOX_ID, 4, 5, NOW)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })

    const failed = await repo.listFailedEvents(50)
    expect(failed).toHaveLength(1)
    await expect(repo.countFailedEvents()).resolves.toBe(3)
    await expect(repo.countFailedEvents()).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
  })
})
