import { inspect } from 'node:util'

import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import { DrizzleAccountsUnitOfWork } from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { DrizzleAccountRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-account.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountRow } from '@workspace/database/accounts'

const ACCOUNT_A = '00000000-0000-4000-8000-000000000001'
const ACCOUNT_B = '00000000-0000-4000-8000-000000000002'
const USER_ID = '00000000-0000-4000-8000-000000000010'

function makeAccountRow(overrides: Partial<AccountRow> = {}): AccountRow {
  const now = new Date('2026-12-01T00:00:00.000Z')
  return {
    accountId: ACCOUNT_A,
    accountNumber: 'ACCT-0001',
    userId: USER_ID,
    accountType: 'CURRENT',
    status: 'ACTIVE',
    currency: 'USD',
    balance: '500.0000',
    overdraftLimit: '200.0000',
    minBalanceFloor: '0.0000',
    interestRate: '0.0000',
    freezeReasonCode: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function makeAggregate(overrides: Partial<AccountRow> = {}): AccountAggregate {
  const row = makeAccountRow(overrides)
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

async function withMockTx<T>(
  txExecutor: object,
  work: (tx: TransactionContext) => Promise<T>,
): Promise<T> {
  const execWithExecute = {
    execute: vi.fn().mockResolvedValue(undefined),
    ...txExecutor,
  }
  const db = {
    transaction: async (callback: (tx: typeof execWithExecute) => Promise<T>) =>
      callback(execWithExecute),
  } as unknown as DrizzleExecutor
  const config = { getOrThrow: vi.fn().mockReturnValue(5000) } as unknown as ConfigService
  return new DrizzleAccountsUnitOfWork(db, config).run(work)
}

describe('drizzle account repository', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null for non-tx reads', async () => {
    const repo = new DrizzleAccountRepository(null)
    await expect(repo.findById(ACCOUNT_A)).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('findById returns reconstituted aggregate or null and maps DB errors', async () => {
    const row = makeAccountRow()
    const limitMock = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([])
    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ limit: limitMock }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAccountRepository(db)
    const found = await repo.findById(ACCOUNT_A)
    expect(found?.id).toBe(ACCOUNT_A)
    expect(found?.balance.toDb()).toBe('500.0000')
    expect(await repo.findById(ACCOUNT_B)).toBeNull()

    limitMock.mockRejectedValueOnce({ code: '55P03' })
    await expect(repo.findById(ACCOUNT_A)).rejects.toMatchObject({
      code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    })
  })

  it('findByAccountNumber, findIdByAccountNumber, and findAllByUserId query exact matches', async () => {
    const row = makeAccountRow({ accountNumber: 'SIGMA-000001' })
    const limitMock = vi
      .fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ accountId: ACCOUNT_A }])
      .mockResolvedValueOnce([])
    const orderByMock = vi.fn().mockResolvedValueOnce([row])
    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: limitMock,
            orderBy: orderByMock,
          }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAccountRepository(db)
    const found = await repo.findByAccountNumber('SIGMA-000001')
    expect(found?.accountNumber).toBe('SIGMA-000001')
    expect(await repo.findByAccountNumber('SIGMA-MISSING')).toBeNull()
    expect(await repo.findIdByAccountNumber('SIGMA-000001')).toBe(ACCOUNT_A)
    expect(await repo.findIdByAccountNumber('SIGMA-MISSING')).toBeNull()

    const list = await repo.findAllByUserId(USER_ID)
    expect(list).toHaveLength(1)
    expect(list[0]?.id).toBe(ACCOUNT_A)
  })

  it('findByIdForUpdate uses SELECT ... FOR UPDATE and returns aggregate or null', async () => {
    const row = makeAccountRow()
    const forMock = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([])
    const txExec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockReturnValue({ for: forMock }),
          }),
        }),
      }),
    }
    const repo = new DrizzleAccountRepository(null)

    const found = await withMockTx(txExec, (tx) => repo.findByIdForUpdate(tx, ACCOUNT_A))
    expect(found?.id).toBe(ACCOUNT_A)
    expect(forMock).toHaveBeenCalledWith('update')

    const missing = await withMockTx(txExec, (tx) => repo.findByIdForUpdate(tx, ACCOUNT_B))
    expect(missing).toBeNull()

    forMock.mockRejectedValueOnce({ code: '40P01' })
    await expect(
      withMockTx(txExec, (tx) => repo.findByIdForUpdate(tx, ACCOUNT_A)),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT })
  })

  it('findByIdsForUpdate deduplicates and locks IDs in one ascending sorted batch query', async () => {
    const rowA = makeAccountRow({ accountId: ACCOUNT_A })
    const rowB = makeAccountRow({ accountId: ACCOUNT_B })
    const whereExprs: string[] = []
    const orderByExprs: string[] = []
    const forMock = vi.fn().mockResolvedValueOnce([rowA, rowB]).mockResolvedValueOnce([])
    const txExec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn((expr: unknown) => {
            whereExprs.push(inspect(expr, { depth: 4 }))
            return {
              orderBy: vi.fn((orderExpr: unknown) => {
                orderByExprs.push(inspect(orderExpr, { depth: 4 }))
                return { for: forMock }
              }),
            }
          }),
        }),
      }),
    }

    const repo = new DrizzleAccountRepository(null)
    const emptyMap = await withMockTx(txExec, (tx) => repo.findByIdsForUpdate(tx, []))
    expect(emptyMap.size).toBe(0)
    expect(txExec.select).not.toHaveBeenCalled()

    const map = await withMockTx(txExec, (tx) =>
      repo.findByIdsForUpdate(tx, [ACCOUNT_B, ACCOUNT_A, ACCOUNT_B]),
    )

    expect(txExec.select).toHaveBeenCalledTimes(1)
    expect(forMock).toHaveBeenCalledWith('update')
    expect([...map.keys()]).toEqual([ACCOUNT_A, ACCOUNT_B])
    expect(whereExprs[0]).toContain(ACCOUNT_A)
    expect(whereExprs[0]).toContain(ACCOUNT_B)
    const whereSummary = String(whereExprs[0])
    expect(whereSummary.indexOf(ACCOUNT_A)).toBeLessThan(whereSummary.indexOf(ACCOUNT_B))
    expect(orderByExprs).toHaveLength(1)

    // Missing row omitted from map; DB error mapped
    const missingMap = await withMockTx(txExec, (tx) => repo.findByIdsForUpdate(tx, [ACCOUNT_A]))
    expect(missingMap.size).toBe(0)

    forMock.mockRejectedValueOnce({ code: '40001' })
    await expect(
      withMockTx(txExec, (tx) => repo.findByIdsForUpdate(tx, [ACCOUNT_A])),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT })
  })

  it('findByUserIdPaginated applies optional filters and handles empty count', async () => {
    const row = makeAccountRow()
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([{ count: 1 }]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockReturnValue({
                  offset: vi.fn().mockResolvedValueOnce([row]),
                }),
              }),
            }),
          }),
        }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAccountRepository(db)
    const res1 = await repo.findByUserIdPaginated({
      userId: USER_ID,
      page: 1,
      pageSize: 20,
      accountType: 'CURRENT',
      accountStatus: 'ACTIVE',
    })
    expect(res1.total).toBe(1)
    expect(res1.items).toHaveLength(1)

    const dbEmptyCount = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockReturnValue({
                  offset: vi.fn().mockResolvedValueOnce([]),
                }),
              }),
            }),
          }),
        }),
    } as unknown as DrizzleExecutor

    const res2 = await new DrizzleAccountRepository(dbEmptyCount).findByUserIdPaginated({
      userId: USER_ID,
      page: 2,
      pageSize: 10,
    })
    expect(res2).toEqual({ items: [], total: 0 })

    const dbErr = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockRejectedValue(new Error('db down')),
        }),
      }),
    } as unknown as DrizzleExecutor
    await expect(
      new DrizzleAccountRepository(dbErr).findByUserIdPaginated({
        userId: USER_ID,
        page: 1,
        pageSize: 10,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
  })

  it('findAccountIdsByUserId works inside/outside tx and maps errors', async () => {
    const orderByMock = vi
      .fn()
      .mockResolvedValueOnce([{ accountId: ACCOUNT_A }, { accountId: ACCOUNT_B }])
      .mockRejectedValueOnce(new Error('fail'))
    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ orderBy: orderByMock }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAccountRepository(db)
    await expect(repo.findAccountIdsByUserId(USER_ID)).resolves.toEqual([ACCOUNT_A, ACCOUNT_B])
    await expect(repo.findAccountIdsByUserId(USER_ID)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })

    const txOrderBy = vi.fn().mockResolvedValueOnce([{ accountId: ACCOUNT_A }])
    await expect(
      withMockTx(
        {
          select: vi.fn().mockReturnValue({
            from: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({ orderBy: txOrderBy }),
            }),
          }),
        },
        (tx) => repo.findAccountIdsByUserId(USER_ID, tx),
      ),
    ).resolves.toEqual([ACCOUNT_A])
  })

  it('create, setOpeningBalance, updateBalanceAndVersion, upsertDailyBalance, suspendOverdraftForUser', async () => {
    const agg = makeAggregate({ balance: '100.0000' })
    const valuesMock = vi.fn().mockResolvedValue(undefined)
    const onConflictMock = vi.fn().mockResolvedValue(undefined)
    const returningMock = vi.fn().mockResolvedValueOnce([{ accountId: ACCOUNT_A }])
    const suspendReturning = vi.fn().mockResolvedValueOnce([{ accountId: ACCOUNT_A }])
    const updateSetMock = vi.fn()

    const txExec = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn((vals: unknown) => {
          valuesMock(vals)
          return {
            onConflictDoUpdate: onConflictMock,
          }
        }),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn((patch: unknown) => {
          updateSetMock(patch)
          return {
            where: vi.fn().mockReturnValue({
              returning: returningMock,
            }),
          }
        }),
      }),
    }

    const repo = new DrizzleAccountRepository(null)

    await withMockTx(txExec, async (tx) => {
      await repo.create(tx, agg)
      expect(valuesMock).toHaveBeenCalledWith(expect.objectContaining({ balance: '0.0000' }))

      await repo.setOpeningBalance(tx, agg)

      const updatedAt = new Date('2026-12-01T00:05:00.000Z')
      await repo.updateBalanceAndVersion(
        tx,
        {
          id: ACCOUNT_A,
          balance: Money.fromDb('200.0000'),
          version: 2,
          updatedAt,
        },
        1,
      )
      expect(updateSetMock).toHaveBeenLastCalledWith({
        balance: '200.0000',
        version: 2,
        updatedAt,
      })

      await repo.upsertDailyBalance(tx, {
        accountId: ACCOUNT_A,
        balanceDateUtc: '2026-12-01',
        balanceAfter: Money.fromDb('200.0000'),
        recordedAt: new Date(),
      })
      expect(onConflictMock).toHaveBeenCalledTimes(1)
    })

    // Optimistic conflict when returning []
    returningMock.mockResolvedValueOnce([])
    await expect(
      withMockTx(txExec, (tx) =>
        repo.updateBalanceAndVersion(
          tx,
          {
            id: ACCOUNT_A,
            balance: Money.fromDb('200.0000'),
            version: 2,
            updatedAt: new Date(),
          },
          1,
        ),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT })

    // suspendOverdraftForUser returns updated count
    const suspendExec = {
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ returning: suspendReturning }),
        }),
      }),
    }
    const suspended = await withMockTx(suspendExec, (tx) =>
      repo.suspendOverdraftForUser(tx, USER_ID, new Date()),
    )
    expect(suspended).toBe(1)

    // Error branches on mutations
    const failCreateExec = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockRejectedValue({
          code: '23514',
          constraint: 'trg_accounts_opening_floor',
        }),
      }),
    }
    const failUpsertExec = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          onConflictDoUpdate: vi.fn().mockRejectedValue(new Error('upsert failed')),
        }),
      }),
    }
    const failWhereExec = {
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockRejectedValue(new Error('update failed')),
        }),
      }),
    }
    const failReturningExec = {
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockRejectedValue(new Error('returning failed')),
          }),
        }),
      }),
    }
    await expect(withMockTx(failCreateExec, (tx) => repo.create(tx, agg))).rejects.toMatchObject({
      code: ErrorCode.ERR_MIN_BALANCE_FLOOR,
    })
    await expect(
      withMockTx(failWhereExec, (tx) => repo.setOpeningBalance(tx, agg)),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    await expect(
      withMockTx(failReturningExec, (tx) =>
        repo.updateBalanceAndVersion(
          tx,
          {
            id: ACCOUNT_A,
            balance: Money.fromDb('200.0000'),
            version: 2,
            updatedAt: new Date(),
          },
          1,
        ),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    await expect(
      withMockTx(failUpsertExec, (tx) =>
        repo.upsertDailyBalance(tx, {
          accountId: ACCOUNT_A,
          balanceDateUtc: '2026-12-01',
          balanceAfter: Money.fromDb('200.0000'),
          recordedAt: new Date(),
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    await expect(
      withMockTx(failReturningExec, (tx) => repo.suspendOverdraftForUser(tx, USER_ID, new Date())),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
  })
})
