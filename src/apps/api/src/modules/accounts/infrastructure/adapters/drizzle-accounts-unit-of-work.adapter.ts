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
          throw toPersistenceError(error)
        }
      },
    )
  }
}
