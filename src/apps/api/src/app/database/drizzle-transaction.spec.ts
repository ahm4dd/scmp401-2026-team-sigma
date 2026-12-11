import { describe, expect, it, vi } from 'vitest'

import {
  drizzleExecutorOf,
  runInDrizzleTransaction,
  toPersistenceError,
} from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

interface FakeTransactionOptions {
  readonly isolationLevel?: string
}

/** Minimal stand-in for drizzle's `db.transaction(cb, config)`: runs cb with a fake tx. */
function fakeDb(onCommit?: () => Promise<void>) {
  const tx = { execute: vi.fn(async () => undefined) }
  const transaction = vi.fn(
    async (
      callback: (executor: typeof tx) => Promise<unknown>,
      _config?: FakeTransactionOptions,
    ) => {
      const result = await callback(tx)
      await onCommit?.()
      return result
    },
  )
  return { db: { transaction } as unknown as DrizzleExecutor, tx, transaction }
}

describe('drizzle transaction helper (ADR 0007, ADR 0005 outbox binding)', () => {
  describe('toPersistenceError', () => {
    it.each(['55P03', '40P01', '40001'])(
      'maps SQLSTATE %s to ERR_CONCURRENT_TX_CONFLICT',
      (code) => {
        expect(toPersistenceError({ code }).code).toBe(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
        expect(toPersistenceError({ cause: { code } }).code).toBe(
          ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
        )
      },
    )

    it('maps 23514 floor trigger constraints to their ADR 0007 / ADR 0012 domain codes', () => {
      expect(
        toPersistenceError({ code: '23514', constraint: 'trg_accounts_debit_within_floor' }).code,
      ).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)
      expect(
        toPersistenceError({
          cause: { code: '23514', constraint: 'trg_accounts_debit_within_floor' },
        }).code,
      ).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)
      expect(
        toPersistenceError({ code: '23514', constraint: 'trg_accounts_opening_floor' }).code,
      ).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)
      expect(
        toPersistenceError({
          cause: { code: '23514', constraint: 'trg_accounts_opening_floor' },
        }).code,
      ).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    })

    it('maps other 23514 check violations (double-entry, reconciliation, unknown) to ERR_TX_ROLLBACK', () => {
      expect(
        toPersistenceError({ code: '23514', constraint: 'trg_ledger_transactions_double_entry' })
          .code,
      ).toBe(ErrorCode.ERR_TX_ROLLBACK)
      expect(
        toPersistenceError({ code: '23514', constraint: 'trg_accounts_balance_matches_journal' })
          .code,
      ).toBe(ErrorCode.ERR_TX_ROLLBACK)
      expect(toPersistenceError({ code: '23514' }).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
    })

    it('maps 23505 and any other failure to ERR_TX_ROLLBACK, never a conflict', () => {
      expect(toPersistenceError({ code: '23505' }).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
      expect(toPersistenceError(new Error('boom')).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
      expect(toPersistenceError('not an object').code).toBe(ErrorCode.ERR_TX_ROLLBACK)
      expect(toPersistenceError(null).code).toBe(ErrorCode.ERR_TX_ROLLBACK)
    })

    it('passes DomainErrors through unchanged', () => {
      const original = new DomainError(ErrorCode.ERR_NOT_FOUND)
      expect(toPersistenceError(original)).toBe(original)
    })
  })

  describe('runInDrizzleTransaction', () => {
    it('opens READ COMMITTED, sets lock_timeout first and binds the handle only while open', async () => {
      const { db, tx, transaction } = fakeDb()
      let captured: TransactionContext | undefined

      const result = await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (handle) => {
        captured = handle
        expect(drizzleExecutorOf(handle)).toBe(tx)
        return 'done'
      })

      expect(result).toBe('done')
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'read committed',
      })
      expect(tx.execute).toHaveBeenCalledTimes(1)
      expect(() => drizzleExecutorOf(captured as TransactionContext)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
      )
    })

    it('maps failures thrown by the work or by commit', async () => {
      const failing = fakeDb()
      await expect(
        runInDrizzleTransaction(failing.db, { lockTimeoutMs: 100 }, async () => {
          throw Object.assign(new Error('lock'), { code: '55P03' })
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
      )

      const commitFails = fakeDb(async () => {
        throw new Error('connection reset')
      })
      await expect(
        runInDrizzleTransaction(commitFails.db, { lockTimeoutMs: 100 }, async () => 'ok'),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
    })

    it('rejects a non-positive or fractional lock timeout', async () => {
      const { db } = fakeDb()
      await expect(
        runInDrizzleTransaction(db, { lockTimeoutMs: 0 }, async () => 'x'),
      ).rejects.toThrowError(RangeError)
      await expect(
        runInDrizzleTransaction(db, { lockTimeoutMs: 1.5 }, async () => 'x'),
      ).rejects.toThrowError(RangeError)
    })
  })

  it('refuses a handle that no transaction created', () => {
    expect(() => drizzleExecutorOf(Object.freeze({}) as TransactionContext)).toThrowError(
      DomainError,
    )
  })
})
