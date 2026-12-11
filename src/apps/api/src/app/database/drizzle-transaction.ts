import { sql } from 'drizzle-orm'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgDatabase } from 'drizzle-orm/pg-core'

/**
 * Anything that can run a Drizzle query: the pooled client or an open transaction.
 */
export type DrizzleExecutor = PgDatabase<NodePgQueryResultHKT, Record<string, unknown>>

export interface DrizzleTransactionOptions {
  /** `SET LOCAL lock_timeout` in milliseconds (ADR 0007, `DB_LOCK_TIMEOUT_MS`). */
  readonly lockTimeoutMs: number
}

interface TransactionState {
  readonly executor: DrizzleExecutor
  open: boolean
}

/** SQLSTATEs that ADR 0007 maps to ERR_CONCURRENT_TX_CONFLICT; everything else is ERR_TX_ROLLBACK. */
const CONCURRENT_CONFLICT_SQLSTATES: ReadonlySet<string> = new Set(['55P03', '40P01', '40001'])

const openTransactions = new WeakMap<TransactionContext, TransactionState>()

function extractSqlState(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  if ('code' in error && typeof error.code === 'string') {
    return error.code
  }
  if ('cause' in error) {
    return extractSqlState(error.cause)
  }
  return undefined
}

/**
 * Translates a driver error into the ADR 0007 / error-catalog code. DomainErrors pass through.
 * 23505 is deliberately NOT a concurrency conflict: the catalog reserves it for the idempotency
 * replay path, which callers handle before this mapping; any other unique violation is a
 * rolled-back transaction.
 */
export function toPersistenceError(error: unknown): DomainError {
  if (error instanceof DomainError) {
    return error
  }
  const sqlState = extractSqlState(error)
  if (sqlState !== undefined && CONCURRENT_CONFLICT_SQLSTATES.has(sqlState)) {
    return new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
  }
  return new DomainError(ErrorCode.ERR_TX_ROLLBACK)
}

/**
 * Runs `work` in one READ COMMITTED transaction with `lock_timeout` set first (ADR 0007), handing
 * it an opaque {@link TransactionContext}. Throwing from `work` rolls back everything written
 * through that context. Driver failures (including commit failures) are mapped with
 * {@link toPersistenceError}.
 */
export async function runInDrizzleTransaction<T>(
  db: DrizzleExecutor,
  options: DrizzleTransactionOptions,
  work: (tx: TransactionContext) => Promise<T>,
): Promise<T> {
  if (!Number.isInteger(options.lockTimeoutMs) || options.lockTimeoutMs <= 0) {
    throw new RangeError('lockTimeoutMs must be a positive integer.')
  }

  try {
    return await db.transaction(
      async (executor) => {
        await executor.execute(
          sql`select set_config('lock_timeout', ${`${options.lockTimeoutMs}ms`}, true)`,
        )

        const context = Object.freeze({}) as TransactionContext
        const state: TransactionState = { executor, open: true }
        openTransactions.set(context, state)
        try {
          return await work(context)
        } finally {
          state.open = false
        }
      },
      { isolationLevel: 'read committed' },
    )
  } catch (error) {
    throw toPersistenceError(error)
  }
}

/**
 * Unwraps a {@link TransactionContext} into the Drizzle transaction it stands for. Fails closed
 * (ERR_INTERNAL) for a handle that was not created by {@link runInDrizzleTransaction} or whose
 * transaction has already finished.
 */
export function drizzleExecutorOf(tx: TransactionContext): DrizzleExecutor {
  const state = openTransactions.get(tx)
  if (state === undefined || !state.open) {
    throw new DomainError(ErrorCode.ERR_INTERNAL)
  }
  return state.executor
}
