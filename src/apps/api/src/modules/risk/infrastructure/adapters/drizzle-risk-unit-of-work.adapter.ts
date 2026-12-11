import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { RiskUnitOfWorkPort } from '@/modules/risk/application/ports/risk-unit-of-work.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/**
 * Drizzle implementation of the risk-owned unit of work: one READ COMMITTED transaction with
 * `lock_timeout = DB_LOCK_TIMEOUT_MS` (ADR 0007), SQLSTATE → ERR_* mapping on failure.
 */
@Injectable()
export class DrizzleRiskUnitOfWork implements RiskUnitOfWorkPort {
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
      // Validated and defaulted (2000 ms) by the env schema at boot.
      { lockTimeoutMs: this.config.getOrThrow<number>('DB_LOCK_TIMEOUT_MS') },
      work,
    )
  }
}
