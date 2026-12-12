import { Inject, Injectable } from '@nestjs/common'
import { idempotencyKeys } from '@workspace/database/ledger'
import { and, eq, gt, lte } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  IdempotencyLookupResult,
  IdempotencyScope,
  IdempotencyStorePort,
  SaveIdempotencyRecordInput,
} from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/**
 * Drizzle repository for `ledger_schema.idempotency_keys` (ADR 0004).
 */
@Injectable()
export class DrizzleIdempotencyStoreRepository implements IdempotencyStorePort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: DrizzleExecutor | null,
  ) {}

  #executor(tx?: TransactionContext): DrizzleExecutor {
    if (tx !== undefined) {
      return drizzleExecutorOf(tx)
    }
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.db
  }

  async findActiveRecord(
    tx: TransactionContext,
    scope: IdempotencyScope,
    now: Date,
  ): Promise<IdempotencyLookupResult> {
    return this.#findActive(this.#executor(tx), scope, now)
  }

  async findActiveRecordOutsideTx(
    scope: IdempotencyScope,
    now: Date,
  ): Promise<IdempotencyLookupResult> {
    return this.#findActive(this.#executor(), scope, now)
  }

  async deleteExpiredRecord(
    tx: TransactionContext,
    scope: IdempotencyScope,
    now: Date,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      await db
        .delete(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, scope.userId),
            eq(idempotencyKeys.method, scope.method),
            eq(idempotencyKeys.path, scope.path),
            eq(idempotencyKeys.idempotencyKey, scope.idempotencyKey),
            lte(idempotencyKeys.expiresAt, now),
          ),
        )
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async deleteExpiredRecords(now: Date): Promise<number> {
    const db = this.#executor()
    try {
      const deleted = await db
        .delete(idempotencyKeys)
        .where(lte(idempotencyKeys.expiresAt, now))
        .returning({ id: idempotencyKeys.idempotencyRecordId })
      return deleted.length
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async saveRecord(tx: TransactionContext, input: SaveIdempotencyRecordInput): Promise<void> {
    const db = this.#executor(tx)
    try {
      await db.insert(idempotencyKeys).values({
        userId: input.userId,
        method: input.method,
        path: input.path,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        responseStatus: input.responseStatus,
        responseBody: input.responseBody,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async #findActive(
    db: DrizzleExecutor,
    scope: IdempotencyScope,
    now: Date,
  ): Promise<IdempotencyLookupResult> {
    try {
      const [row] = await db
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, scope.userId),
            eq(idempotencyKeys.method, scope.method),
            eq(idempotencyKeys.path, scope.path),
            eq(idempotencyKeys.idempotencyKey, scope.idempotencyKey),
            gt(idempotencyKeys.expiresAt, now),
          ),
        )
        .limit(1)

      if (!row) {
        return { found: false }
      }
      return {
        found: true,
        requestHash: row.requestHash,
        responseStatus: row.responseStatus,
        responseBody: row.responseBody,
        expiresAt: row.expiresAt,
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
