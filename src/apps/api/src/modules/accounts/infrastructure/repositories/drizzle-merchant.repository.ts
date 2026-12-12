import { Inject, Injectable } from '@nestjs/common'
import { merchants } from '@workspace/database/ledger'
import { and, asc, eq, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  ListMerchantsRepoQuery,
  ListMerchantsRepoResult,
  MerchantRecord,
  MerchantRepositoryPort,
} from '@/modules/accounts/application/ports/merchant.repository.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { MerchantRow } from '@workspace/database/ledger'
import type { SQL } from 'drizzle-orm'

function toMerchantRecord(row: MerchantRow): MerchantRecord {
  return {
    merchantId: row.merchantId,
    merchantCode: row.merchantCode,
    name: row.name,
    category: row.category,
    feeAmount: Money.fromDb(row.feeAmount),
    currency: 'USD',
    active: row.isActive,
  }
}

/**
 * Drizzle repository for registered merchants (`ledger_schema.merchants`, ADR 0003).
 */
@Injectable()
export class DrizzleMerchantRepository implements MerchantRepositoryPort {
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

  async findById(merchantId: string, tx?: TransactionContext): Promise<MerchantRecord | null> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select()
        .from(merchants)
        .where(eq(merchants.merchantId, merchantId))
        .limit(1)
      return row ? toMerchantRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findPaginated(query: ListMerchantsRepoQuery): Promise<ListMerchantsRepoResult> {
    const db = this.#executor()
    const conditions: SQL[] = []
    if (query.activeOnly) {
      conditions.push(eq(merchants.isActive, true))
    }
    if (query.category !== undefined) {
      conditions.push(eq(merchants.category, query.category))
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const offset = (query.page - 1) * query.pageSize

    try {
      const [countRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(merchants)
        .where(whereClause)

      const rows = await db
        .select()
        .from(merchants)
        .where(whereClause)
        .orderBy(asc(merchants.name), asc(merchants.merchantId))
        .limit(query.pageSize)
        .offset(offset)

      return {
        items: rows.map((row) => toMerchantRecord(row)),
        total: countRow?.count ?? 0,
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
