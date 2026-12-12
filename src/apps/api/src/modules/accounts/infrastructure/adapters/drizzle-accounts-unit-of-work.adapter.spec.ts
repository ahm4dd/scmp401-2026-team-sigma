import { describe, expect, it, vi } from 'vitest'

import { DrizzleAccountsUnitOfWork } from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { ConfigService } from '@nestjs/config'

function makeConfig(lockTimeoutMs = 5000): ConfigService {
  return {
    getOrThrow: vi.fn().mockReturnValue(lockTimeoutMs),
  } as unknown as ConfigService
}

describe('drizzle accounts unit of work', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null', async () => {
    const uow = new DrizzleAccountsUnitOfWork(null, makeConfig())
    await expect(uow.run(() => Promise.resolve('ok'))).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('sets lock_timeout, runs work, forces immediate constraints, and returns result', async () => {
    const txExecutor = {
      execute: vi.fn().mockResolvedValue(undefined),
    }
    const db = {
      transaction: vi.fn(async (callback: (tx: typeof txExecutor) => Promise<unknown>) =>
        callback(txExecutor),
      ),
    } as unknown as DrizzleExecutor

    const uow = new DrizzleAccountsUnitOfWork(db, makeConfig(3500))
    const result = await uow.run((_tx) => Promise.resolve('done'))

    expect(result).toBe('done')
    expect(txExecutor.execute).toHaveBeenCalledTimes(2)
  })

  it('maps deferred constraint trigger errors raised on SET CONSTRAINTS ALL IMMEDIATE', async () => {
    const txExecutor = {
      execute: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce({
        code: '23514',
        constraint: 'trg_accounts_debit_within_floor',
      }),
    }
    const db = {
      transaction: vi.fn(async (callback: (tx: typeof txExecutor) => Promise<unknown>) =>
        callback(txExecutor),
      ),
    } as unknown as DrizzleExecutor

    const uow = new DrizzleAccountsUnitOfWork(db, makeConfig())
    await expect(uow.run(() => Promise.resolve('should-fail'))).rejects.toMatchObject({
      code: ErrorCode.ERR_INSUFFICIENT_FUNDS,
    })
  })
})
