import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import {
  drizzleExecutorOf,
  runInDrizzleTransaction,
  toPersistenceError,
} from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const DEBIT_FLOOR_CONSTRAINT = 'trg_accounts_debit_within_floor'
const OPENING_FLOOR_CONSTRAINT = 'trg_accounts_opening_floor'

function extractPgErrorDetails(error: unknown): {
  readonly code?: string
  readonly constraint?: string
} {
  if (typeof error !== 'object' || error === null) {
    return {}
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const constraint =
    'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined
  if (code !== undefined) {
    return { code, constraint }
  }
  if ('cause' in error) {
    return extractPgErrorDetails(error.cause)
  }
  return {}
}

export function toAccountsPersistenceError(error: unknown): DomainError {
  if (error instanceof DomainError) {
    return error
  }
  const { code, constraint } = extractPgErrorDetails(error)
  if (code === '23514') {
    if (constraint === DEBIT_FLOOR_CONSTRAINT) {
      return new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
    }
    if (constraint === OPENING_FLOOR_CONSTRAINT) {
      return new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    }
    return new DomainError(ErrorCode.ERR_TX_ROLLBACK)
  }
  return toPersistenceError(error)
}

/**
 * Drizzle unit of work for the accounts bounded context (ADR 0007, ADR 0012).
 * Forces deferred ledger/opening constraints inside the error boundary so SQLSTATE 23514
 * trigger constraints map deterministically to their catalog ERR_* codes.
 */
@Injectable()
export class DrizzleAccountsUnitOfWork implements AccountsUnitOfWorkPort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: DrizzleExecutor | null,
    private readonly config: ConfigService,
  ) {}

  async run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return runInDrizzleTransaction(
      this.db,
      { lockTimeoutMs: this.config.getOrThrow<number>('DB_LOCK_TIMEOUT_MS') },
      async (tx) => {
        try {
          const result = await work(tx)
          await drizzleExecutorOf(tx).execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)
          return result
        } catch (error) {
          throw toAccountsPersistenceError(error)
        }
      },
    )
  }
}
