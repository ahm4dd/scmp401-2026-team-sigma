import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { DrizzleAccountsUnitOfWork } from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { DrizzleIdempotencyStoreRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-idempotency-store.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const SCOPE = {
  userId: 'user-1',
  method: 'POST',
  path: '/api/v1/accounts',
  idempotencyKey: '00000000-0000-4000-8000-000000000001',
}

async function withMockTx<T>(
  txExecutor: object,
  work: (tx: TransactionContext) => Promise<T>,
): Promise<T> {
  const exec = {
    execute: vi.fn().mockResolvedValue(undefined),
    ...txExecutor,
  }
  const db = {
    transaction: async (callback: (tx: typeof exec) => Promise<T>) => callback(exec),
  } as unknown as DrizzleExecutor
  const config = { getOrThrow: vi.fn().mockReturnValue(5000) } as unknown as ConfigService
  return new DrizzleAccountsUnitOfWork(db, config).run(work)
}

describe('drizzle idempotency store repository', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null outside tx', async () => {
    const repo = new DrizzleIdempotencyStoreRepository(null)
    await expect(repo.findActiveRecordOutsideTx(SCOPE, new Date())).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('findActiveRecordOutsideTx and findActiveRecord return found/not-found and map errors', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const expiresAt = new Date('2026-12-02T12:00:00.000Z')
    const limitMock = vi
      .fn()
      .mockResolvedValueOnce([
        {
          requestHash: 'hash-1',
          responseStatus: 201,
          responseBody: { accountId: 'acc-1' },
          expiresAt,
        },
      ])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce({ code: '55P03' })

    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ limit: limitMock }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleIdempotencyStoreRepository(db)
    await expect(repo.findActiveRecordOutsideTx(SCOPE, now)).resolves.toEqual({
      found: true,
      requestHash: 'hash-1',
      responseStatus: 201,
      responseBody: { accountId: 'acc-1' },
      expiresAt,
    })
    await expect(repo.findActiveRecordOutsideTx(SCOPE, now)).resolves.toEqual({ found: false })
    await expect(repo.findActiveRecordOutsideTx(SCOPE, now)).rejects.toMatchObject({
      code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    })

    const txLimit = vi.fn().mockResolvedValueOnce([])
    const txRes = await withMockTx(
      {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ limit: txLimit }),
          }),
        }),
      },
      (tx) => repo.findActiveRecord(tx, SCOPE, now),
    )
    expect(txRes).toEqual({ found: false })
  })

  it('deleteExpiredRecord and saveRecord execute and map DB errors', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const expires = new Date('2026-12-02T12:00:00.000Z')
    const repo = new DrizzleIdempotencyStoreRepository(null)

    const delWhere = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('del'))
    const insertValues = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ code: '40001' })

    const txExec = {
      delete: vi.fn().mockReturnValue({ where: delWhere }),
      insert: vi.fn().mockReturnValue({ values: insertValues }),
    }

    await withMockTx(txExec, async (tx) => {
      await repo.deleteExpiredRecord(tx, SCOPE, now)
      await expect(repo.deleteExpiredRecord(tx, SCOPE, now)).rejects.toMatchObject({
        code: ErrorCode.ERR_TX_ROLLBACK,
      })

      await repo.saveRecord(tx, {
        ...SCOPE,
        requestHash: 'hash-1',
        responseStatus: 201,
        responseBody: { ok: true },
        createdAt: now,
        expiresAt: expires,
      })
      await expect(
        repo.saveRecord(tx, {
          ...SCOPE,
          requestHash: 'hash-1',
          responseStatus: 201,
          responseBody: { ok: true },
          createdAt: now,
          expiresAt: expires,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT })
    })
  })

  it('deleteExpiredRecords deletes expired rows in bounded batches and maps DB errors', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: null })
      .mockRejectedValueOnce(new Error('db fail'))
    const db = { execute } as unknown as DrizzleExecutor

    const repo = new DrizzleIdempotencyStoreRepository(db)
    await expect(repo.deleteExpiredRecords(now, 2)).resolves.toBe(5)
    expect(execute).toHaveBeenCalledTimes(3)

    await expect(repo.deleteExpiredRecords(now, 2)).resolves.toBe(0)
    expect(execute).toHaveBeenCalledTimes(4)

    await expect(repo.deleteExpiredRecords(now, 2)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
    await expect(repo.deleteExpiredRecords(now, 0)).rejects.toThrowError(RangeError)
  })
})
