import { Inject, Injectable } from '@nestjs/common'
import { accountDailyBalances, accounts } from '@workspace/database/accounts'
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  AccountMutationPatch,
  AccountRepositoryPort,
  AccountStatusMutationPatch,
  ListAccountsByUserQuery,
  ListAccountsByUserResult,
  UpsertDailyBalanceInput,
} from '@/modules/accounts/application/ports/account.repository.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountRow } from '@workspace/database/accounts'

function toAggregate(row: AccountRow): AccountAggregate {
  return AccountAggregate.reconstitute({
    id: row.accountId,
    accountNumber: row.accountNumber,
    userId: row.userId,
    accountType: row.accountType,
    status: row.status,
    currency: row.currency,
    balance: Money.fromDb(row.balance),
    overdraftLimit: Money.fromDb(row.overdraftLimit),
    minBalanceFloor: Money.fromDb(row.minBalanceFloor),
    interestRate: row.interestRate,
    freezeReasonCode: row.freezeReasonCode,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

/**
 * Drizzle repository for `accounts_schema` (ADR 0003).
 * Uses column-level updates only for `sigma_app`-permitted columns.
 */
@Injectable()
export class DrizzleAccountRepository implements AccountRepositoryPort {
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

  async findById(accountId: string): Promise<AccountAggregate | null> {
    const db = this.#executor()
    try {
      const [row] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.accountId, accountId))
        .limit(1)
      return row ? toAggregate(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findByAccountNumber(
    accountNumber: string,
    tx?: TransactionContext,
  ): Promise<AccountAggregate | null> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.accountNumber, accountNumber))
        .limit(1)
      return row ? toAggregate(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findIdByAccountNumber(
    accountNumber: string,
    tx?: TransactionContext,
  ): Promise<string | null> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({ accountId: accounts.accountId })
        .from(accounts)
        .where(eq(accounts.accountNumber, accountNumber))
        .limit(1)
      return row ? row.accountId : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findByIdForUpdate(
    tx: TransactionContext,
    accountId: string,
  ): Promise<AccountAggregate | null> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.accountId, accountId))
        .limit(1)
        .for('update')
      return row ? toAggregate(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findByIdsForUpdate(
    tx: TransactionContext,
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, AccountAggregate>> {
    const db = this.#executor(tx)
    const sortedIds = [...new Set(accountIds)].toSorted()
    const result = new Map<string, AccountAggregate>()
    if (sortedIds.length === 0) {
      return result
    }
    try {
      const rows = await db
        .select()
        .from(accounts)
        .where(inArray(accounts.accountId, sortedIds))
        .orderBy(asc(accounts.accountId))
        .for('update')
      for (const row of rows) {
        result.set(row.accountId, toAggregate(row))
      }
      return result
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findAllByUserId(userId: string): Promise<readonly AccountAggregate[]> {
    const db = this.#executor()
    try {
      const rows = await db
        .select()
        .from(accounts)
        .where(eq(accounts.userId, userId))
        .orderBy(asc(accounts.createdAt), asc(accounts.accountId))
      return rows.map((row) => toAggregate(row))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findByUserIdPaginated(query: ListAccountsByUserQuery): Promise<ListAccountsByUserResult> {
    const db = this.#executor()
    const conditions = [eq(accounts.userId, query.userId)]
    if (query.accountType !== undefined) {
      conditions.push(eq(accounts.accountType, query.accountType))
    }
    if (query.accountStatus !== undefined) {
      conditions.push(eq(accounts.status, query.accountStatus))
    }
    const whereClause = and(...conditions)
    const offset = (query.page - 1) * query.pageSize

    try {
      const [countRows, rows] = await Promise.all([
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(accounts)
          .where(whereClause),
        db
          .select()
          .from(accounts)
          .where(whereClause)
          .orderBy(asc(accounts.createdAt), asc(accounts.accountId))
          .limit(query.pageSize)
          .offset(offset),
      ])

      return {
        items: rows.map((row) => toAggregate(row)),
        total: countRows[0]?.count ?? 0,
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async countFrozenByUserId(tx: TransactionContext, userId: string): Promise<number> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({ frozen: sql<number>`count(*)::int` })
        .from(accounts)
        .where(and(eq(accounts.userId, userId), eq(accounts.status, 'FROZEN')))
      return row?.frozen ?? 0
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findAccountIdsByUserId(
    userId: string,
    tx?: TransactionContext,
  ): Promise<readonly string[]> {
    const db = this.#executor(tx)
    try {
      const rows = await db
        .select({ accountId: accounts.accountId })
        .from(accounts)
        .where(eq(accounts.userId, userId))
        .orderBy(asc(accounts.accountId))
      return rows.map((row) => row.accountId)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async create(tx: TransactionContext, account: AccountAggregate): Promise<void> {
    const db = this.#executor(tx)
    try {
      // Accounts open at 0.0000; any opening deposit posts via double-entry DEPOSIT in the same tx (ADR 0012).
      await db.insert(accounts).values({
        accountId: account.id,
        accountNumber: account.accountNumber,
        userId: account.userId,
        accountType: account.accountType,
        status: account.status,
        currency: account.currency,
        balance: '0.0000',
        overdraftLimit: account.overdraftLimit.toDb(),
        minBalanceFloor: account.minBalanceFloor.toDb(),
        interestRate: account.interestRate,
        freezeReasonCode: account.freezeReasonCode,
        version: account.version,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async setOpeningBalance(tx: TransactionContext, account: AccountAggregate): Promise<void> {
    const db = this.#executor(tx)
    try {
      await db
        .update(accounts)
        .set({
          balance: account.balance.toDb(),
          updatedAt: account.updatedAt,
        })
        .where(eq(accounts.accountId, account.id))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async updateBalanceAndVersion(
    tx: TransactionContext,
    patch: AccountMutationPatch,
    expectedVersion: number,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      const updated = await db
        .update(accounts)
        .set({
          balance: patch.balance.toDb(),
          version: patch.version,
          updatedAt: patch.updatedAt,
        })
        .where(and(eq(accounts.accountId, patch.id), eq(accounts.version, expectedVersion)))
        .returning({ accountId: accounts.accountId })

      if (updated.length === 0) {
        throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async updateStatusAndVersion(
    tx: TransactionContext,
    patch: AccountStatusMutationPatch,
    expectedVersion: number,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      const updated = await db
        .update(accounts)
        .set({
          status: patch.status,
          freezeReasonCode: patch.freezeReasonCode,
          version: patch.version,
          updatedAt: patch.updatedAt,
        })
        .where(and(eq(accounts.accountId, patch.id), eq(accounts.version, expectedVersion)))
        .returning({ accountId: accounts.accountId })

      if (updated.length === 0) {
        throw new DomainError(ErrorCode.ERR_PRECONDITION_FAILED)
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async upsertDailyBalance(tx: TransactionContext, input: UpsertDailyBalanceInput): Promise<void> {
    const db = this.#executor(tx)
    const balance = input.balanceAfter.toDb()
    try {
      await db
        .insert(accountDailyBalances)
        .values({
          accountId: input.accountId,
          balanceDate: input.balanceDateUtc,
          minDailyBalance: balance,
          closingBalance: balance,
          recordedAt: input.recordedAt,
        })
        .onConflictDoUpdate({
          target: [accountDailyBalances.accountId, accountDailyBalances.balanceDate],
          set: {
            minDailyBalance: sql`LEAST(${accountDailyBalances.minDailyBalance}, ${balance}::numeric)`,
            closingBalance: balance,
            recordedAt: input.recordedAt,
          },
        })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async suspendOverdraftForUser(
    tx: TransactionContext,
    userId: string,
    updatedAt: Date,
  ): Promise<number> {
    const db = this.#executor(tx)
    try {
      const updated = await db
        .update(accounts)
        .set({
          overdraftLimit: '0.0000',
          version: sql`${accounts.version} + 1`,
          updatedAt,
        })
        .where(
          and(
            eq(accounts.userId, userId),
            eq(accounts.accountType, 'CURRENT'),
            gt(accounts.overdraftLimit, '0.0000'),
          ),
        )
        .returning({ accountId: accounts.accountId })
      return updated.length
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
