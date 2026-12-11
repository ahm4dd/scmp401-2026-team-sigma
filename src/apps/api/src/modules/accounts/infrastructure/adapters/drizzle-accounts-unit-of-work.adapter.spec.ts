import { describe, expect, it, vi } from 'vitest'

import {
  DrizzleAccountsUnitOfWork,
  toAccountsPersistenceError,
} from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { ConfigService } from '@nestjs/config'

function makeConfig(lockTimeoutMs = 5000): ConfigService {
  return {
    getOrThrow: vi.fn().mockReturnValue(lockTimeoutMs),
  } as unknown as ConfigService
}

describe('toAccountsPersistenceError', () => {
  it('returns existing DomainError unchanged', () => {
    const err = new DomainError(ErrorCode.ERR_NOT_FOUND, 'missing')
    expect(toAccountsPersistenceError(err)).toBe(err)
  })

  it('maps SQLSTATE 23514 trg_accounts_debit_within_floor to ERR_INSUFFICIENT_FUNDS', () => {
    const err = toAccountsPersistenceError({
      code: '23514',
      constraint: 'trg_accounts_debit_within_floor',
    })
    expect(err).toBeInstanceOf(DomainError)
    expect(err.code).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)
  })

  it('maps SQLSTATE 23514 trg_accounts_opening_floor inside cause to ERR_MIN_BALANCE_FLOOR', () => {
    const err = toAccountsPersistenceError({
      cause: {
        code: '23514',
        constraint: 'trg_accounts_opening_floor',
      },
    })
    expect(err).toBeInstanceOf(DomainError)
    expect(err.code).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)
  })

  it('maps other SQLSTATE 23514 constraints to ERR_TX_ROLLBACK', () => {
    const err = toAccountsPersistenceError({
      code: '23514',
      constraint: 'some_other_check_constraint',
    })
    expect(err.code).toBe(ErrorCode.ERR_TX_ROLLBACK)
  })

  it('maps SQLSTATE 55P03/40P01/40001 to ERR_CONCURRENT_TX_CONFLICT via toPersistenceError', () => {
    expect(toAccountsPersistenceError({ code: '55P03' }).code).toBe(
      ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    )
    expect(toAccountsPersistenceError({ code: '40P01' }).code).toBe(
      ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    )
    expect(toAccountsPersistenceError({ code: '40001' }).code).toBe(
      ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    )
  })

  it('handles primitive and unknown errors safely as ERR_TX_ROLLBACK', () => {
    expect(toAccountsPersistenceError(null).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
    expect(toAccountsPersistenceError('boom').code).toBe(ErrorCode.ERR_TX_ROLLBACK)
    expect(toAccountsPersistenceError({ message: 'no code' }).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
  })
})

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
