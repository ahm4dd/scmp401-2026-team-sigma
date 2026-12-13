import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { GlAccountCode } from '@/modules/accounts/domain/accounts.constants.js'
import { DrizzleAccountsUnitOfWork } from '@/modules/accounts/infrastructure/adapters/drizzle-accounts-unit-of-work.adapter.js'
import { DrizzleLedgerRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-ledger.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const ACCT_A = '00000000-0000-4000-8000-000000000001'
const ACCT_B = '00000000-0000-4000-8000-000000000002'
const USER_A = '00000000-0000-4000-8000-000000000010'
const USER_B = '00000000-0000-4000-8000-000000000020'
const TX_1 = '00000000-0000-4000-8000-000000000101'
const TX_2 = '00000000-0000-4000-8000-000000000102'

async function withMockTx<T>(
  txExecutor: object,
  work: (tx: TransactionContext) => Promise<T>,
): Promise<T> {
  const exec = {
    execute: vi.fn().mockResolvedValue(undefined),
    ...txExecutor,
  }
  const db = {
    transaction: async (callback: (tx: typeof exec) => Promise<T>) => callback(exec),
  } as unknown as DrizzleExecutor
  const config = { getOrThrow: vi.fn().mockReturnValue(5000) } as unknown as ConfigService
  return new DrizzleAccountsUnitOfWork(db, config).run(work)
}

function makeSelectJoin(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      innerJoin: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue(rows),
            }),
          }),
        }),
      }),
    }),
  }
}

function makeSelectDebit(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue(rows),
      }),
    }),
  }
}

describe('drizzle ledger repository', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null without tx', async () => {
    const repo = new DrizzleLedgerRepository(null)
    await expect(repo.getPendingHoldTotal(ACCT_A)).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('getPendingHoldTotal handles values, empty rows, tx context, and errors', async () => {
    const whereMock = vi
      .fn()
      .mockResolvedValueOnce([{ total: '45.5000' }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce({ code: '55P03' })
    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({ where: whereMock }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleLedgerRepository(db)
    expect((await repo.getPendingHoldTotal(ACCT_A)).toDb()).toBe('45.5000')
    expect((await repo.getPendingHoldTotal(ACCT_A)).toDb()).toBe('0.0000')
    await expect(repo.getPendingHoldTotal(ACCT_A)).rejects.toMatchObject({
      code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    })

    const txWhere = vi.fn().mockResolvedValueOnce([{ total: '12.0000' }])
    const txRes = await withMockTx(
      { select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where: txWhere }) }) },
      (tx) => repo.getPendingHoldTotal(ACCT_A, tx),
    )
    expect(txRes.toDb()).toBe('12.0000')
  })

  it('getPendingHoldTotalsForAccounts handles empty input, grouped rows, and DB errors', async () => {
    const repoNoDb = new DrizzleLedgerRepository(null)
    expect((await repoNoDb.getPendingHoldTotalsForAccounts([])).size).toBe(0)

    const groupByMock = vi
      .fn()
      .mockResolvedValueOnce([{ accountId: ACCT_A, total: '10.0000' }])
      .mockRejectedValueOnce(new Error('db fail'))
    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ groupBy: groupByMock }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleLedgerRepository(db)
    const map = await repo.getPendingHoldTotalsForAccounts([ACCT_A, ACCT_B])
    expect(map.get(ACCT_A)?.toDb()).toBe('10.0000')
    expect(map.has(ACCT_B)).toBe(false)

    await expect(repo.getPendingHoldTotalsForAccounts([ACCT_A])).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
  })

  it('daily UTC aggregation queries return Money and map DB errors', async () => {
    const dayStart = new Date('2026-12-01T00:00:00.000Z')
    const dayEnd = new Date('2026-12-02T00:00:00.000Z')
    const repo = new DrizzleLedgerRepository(null)

    const simpleWhere = vi
      .fn()
      .mockResolvedValueOnce([{ total: '300.0000' }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('err1'))
      .mockResolvedValueOnce([{ total: '900.0000' }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('err2'))

    const joinWhere = vi
      .fn()
      .mockResolvedValueOnce([{ total: '150.0000' }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('err3'))

    const txExec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: simpleWhere,
          innerJoin: vi.fn().mockReturnValue({ where: joinWhere }),
        }),
      }),
    }

    await withMockTx(txExec, async (tx) => {
      expect((await repo.getDailyWithdrawalTotalUtc(tx, ACCT_A, dayStart, dayEnd)).toDb()).toBe(
        '300.0000',
      )
      expect((await repo.getDailyWithdrawalTotalUtc(tx, ACCT_A, dayStart, dayEnd)).toDb()).toBe(
        '0.0000',
      )
      await expect(
        repo.getDailyWithdrawalTotalUtc(tx, ACCT_A, dayStart, dayEnd),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })

      expect((await repo.getDailyTransferTotalUtc(tx, ACCT_A, dayStart, dayEnd)).toDb()).toBe(
        '900.0000',
      )
      expect((await repo.getDailyTransferTotalUtc(tx, ACCT_A, dayStart, dayEnd)).toDb()).toBe(
        '0.0000',
      )
      await expect(
        repo.getDailyTransferTotalUtc(tx, ACCT_A, dayStart, dayEnd),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })

      expect(
        (await repo.getDailyOutboundTotalForUserUtc(tx, USER_A, dayStart, dayEnd)).toDb(),
      ).toBe('150.0000')
      expect(
        (await repo.getDailyOutboundTotalForUserUtc(tx, USER_A, dayStart, dayEnd)).toDb(),
      ).toBe('0.0000')
      await expect(
        repo.getDailyOutboundTotalForUserUtc(tx, USER_A, dayStart, dayEnd),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })
  })

  it('postTransactionWithJournal resolves GL accounts, inserts entries, handles customer-only/empty legs and missing GL', async () => {
    const repo = new DrizzleLedgerRepository(null)
    const now = new Date('2026-12-01T10:00:00.000Z')
    const insertCalls: unknown[] = []

    const txExec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi
            .fn()
            .mockResolvedValueOnce([{ glAccountId: 'gl-1', glCode: GlAccountCode.CASH_CLEARING }]),
        }),
      }),
      insert: vi.fn().mockReturnValue({
        values: vi.fn((vals: unknown) => {
          insertCalls.push(vals)
          return Promise.resolve(undefined)
        }),
      }),
    }

    await withMockTx(txExec, async (tx) => {
      await repo.postTransactionWithJournal(tx, {
        transactionId: TX_1,
        sourceAccountId: null,
        destinationAccountId: ACCT_A,
        merchantId: null,
        transactionType: 'DEPOSIT',
        status: 'COMPLETED',
        amount: Money.fromDb('100.0000'),
        feeAmount: Money.zero(),
        referenceNote: 'cash deposit',
        amlFlagged: false,
        idempotencyKey: 'idem-1',
        createdAt: now,
        settledAt: now,
        legs: [
          {
            kind: 'GL',
            glCode: GlAccountCode.CASH_CLEARING,
            side: 'DEBIT',
            amount: Money.fromDb('100.0000'),
          },
          {
            kind: 'CUSTOMER',
            accountId: ACCT_A,
            side: 'CREDIT',
            amount: Money.fromDb('100.0000'),
            balanceAfter: Money.fromDb('100.0000'),
          },
        ],
      })

      // Empty legs skips journalEntries insert and GL query
      await repo.postTransactionWithJournal(tx, {
        transactionId: TX_2,
        sourceAccountId: ACCT_A,
        destinationAccountId: ACCT_B,
        merchantId: null,
        transactionType: 'TRANSFER',
        status: 'COMPLETED',
        amount: Money.fromDb('50.0000'),
        feeAmount: Money.zero(),
        referenceNote: null,
        amlFlagged: false,
        idempotencyKey: null,
        createdAt: now,
        settledAt: now,
        legs: [],
      })
    })
    expect(insertCalls).toHaveLength(3)

    // Missing GL code maps to ERR_TX_ROLLBACK
    const missingGlExec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValueOnce([]),
        }),
      }),
    }
    await expect(
      withMockTx(missingGlExec, (tx) =>
        repo.postTransactionWithJournal(tx, {
          transactionId: TX_1,
          sourceAccountId: null,
          destinationAccountId: ACCT_A,
          merchantId: null,
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          amount: Money.fromDb('10.0000'),
          feeAmount: Money.zero(),
          referenceNote: null,
          amlFlagged: false,
          idempotencyKey: null,
          createdAt: now,
          settledAt: now,
          legs: [
            {
              kind: 'GL',
              glCode: GlAccountCode.CASH_CLEARING,
              side: 'DEBIT',
              amount: Money.fromDb('10.0000'),
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
  })

  it('findTransactionHistory supports filters, pagination, leg selection modes, empty results, and errors', async () => {
    const t1 = new Date('2026-12-01T12:00:00.000Z')
    const t2 = new Date('2026-12-01T11:00:00.000Z')
    const makeTxRow = (id: string, createdAt: Date) => ({
      transactionId: id,
      sourceAccountId: ACCT_A,
      destinationAccountId: ACCT_B,
      merchantId: null,
      invoiceReference: null,
      amount: '50.0000',
      feeAmount: '1.0000',
      transactionType: 'TRANSFER' as const,
      status: 'COMPLETED' as const,
      referenceNote: 'rent',
      amlFlagged: false,
      createdAt,
      settledAt: createdAt,
    })

    // 1. Query with accountId + filters + cursor + hasMore = true (returns pageSize + 1 rows)
    const db1 = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValueOnce([makeTxRow(TX_1, t1), makeTxRow(TX_2, t2)]),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { transactionId: TX_1, accountId: null, side: 'DEBIT', balanceAfter: null },
              { transactionId: TX_1, accountId: ACCT_A, side: 'DEBIT', balanceAfter: '150.0000' },
              { transactionId: TX_1, accountId: ACCT_B, side: 'CREDIT', balanceAfter: '250.0000' },
            ]),
          }),
        }),
    } as unknown as DrizzleExecutor

    const res1 = await new DrizzleLedgerRepository(db1).findTransactionHistory({
      accountId: ACCT_B,
      transactionType: 'TRANSFER',
      status: 'COMPLETED',
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-02T00:00:00.000Z'),
      cursor: { createdAt: t1, transactionId: TX_2 },
      pageSize: 1,
    })
    expect(res1.hasMore).toBe(true)
    expect(res1.items).toHaveLength(1)
    expect(res1.items[0]?.balanceAfter?.toDb()).toBe('250.0000')
    expect(res1.items[0]?.totalAmount.toDb()).toBe('51.0000')

    // 2. Scoped account IDs picking CREDIT fallback + null balanceAfter -> null
    const db2 = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValueOnce([makeTxRow(TX_1, t1)]),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi
              .fn()
              .mockResolvedValueOnce([
                { transactionId: TX_1, accountId: ACCT_B, side: 'CREDIT', balanceAfter: null },
              ]),
          }),
        }),
    } as unknown as DrizzleExecutor

    const res2 = await new DrizzleLedgerRepository(db2).findTransactionHistory({
      scopedAccountIds: [ACCT_B],
      pageSize: 10,
    })
    expect(res2.hasMore).toBe(false)
    expect(res2.items[0]?.balanceAfter).toBeNull()

    // 2b. Non-participant staff read (participantAccountIds doesn't match) -> null
    const dbNonPart = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValueOnce([makeTxRow(TX_1, t1)]),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { transactionId: TX_1, accountId: ACCT_A, side: 'DEBIT', balanceAfter: '150.0000' },
              { transactionId: TX_1, accountId: ACCT_B, side: 'CREDIT', balanceAfter: '250.0000' },
            ]),
          }),
        }),
    } as unknown as DrizzleExecutor

    const resStaff = await new DrizzleLedgerRepository(dbNonPart).findTransactionHistory({
      accountId: ACCT_A,
      participantAccountIds: [],
      pageSize: 10,
    })
    expect(resStaff.items[0]?.balanceAfter).toBeNull()

    // 2c. Participant staff read without accountId matches own DEBIT leg
    const dbPart = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValueOnce([makeTxRow(TX_1, t1)]),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi
              .fn()
              .mockResolvedValueOnce([
                { transactionId: TX_1, accountId: ACCT_A, side: 'DEBIT', balanceAfter: '150.0000' },
              ]),
          }),
        }),
    } as unknown as DrizzleExecutor

    const resStaffOwn = await new DrizzleLedgerRepository(dbPart).findTransactionHistory({
      participantAccountIds: [ACCT_A],
      pageSize: 10,
    })
    expect(resStaffOwn.items[0]?.balanceAfter?.toDb()).toBe('150.0000')

    // 3. No filters + empty rows
    const dbEmpty = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce([]),
              }),
            }),
          }),
        }),
      }),
    } as unknown as DrizzleExecutor
    expect(
      await new DrizzleLedgerRepository(dbEmpty).findTransactionHistory({ pageSize: 10 }),
    ).toEqual({
      items: [],
      hasMore: false,
    })

    // 4. DB failure
    const dbErr = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockRejectedValueOnce(new Error('history fail')),
              }),
            }),
          }),
        }),
      }),
    } as unknown as DrizzleExecutor
    await expect(
      new DrizzleLedgerRepository(dbErr).findTransactionHistory({ pageSize: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
  })

  it('findTransferById handles missing tx, missing accounts, full record, and DB errors', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const baseTx = {
      transactionId: TX_1,
      sourceAccountId: ACCT_A,
      destinationAccountId: ACCT_B,
      merchantId: null,
      transactionType: 'TRANSFER',
      status: 'COMPLETED',
      amount: '75.0000',
      feeAmount: '0.0000',
      currency: 'USD',
      referenceNote: 'gift',
      amlFlagged: false,
      idempotencyKey: 'idem-1',
      createdAt: now,
      settledAt: now,
    }

    // Not found
    const dbNone = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValueOnce([]) }),
        }),
      }),
    } as unknown as DrizzleExecutor
    expect(await new DrizzleLedgerRepository(dbNone).findTransferById(TX_1)).toBeNull()

    // Missing owner user lookup
    const dbNoUsers = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValueOnce([baseTx]) }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([]),
          }),
        }),
    } as unknown as DrizzleExecutor
    expect(await new DrizzleLedgerRepository(dbNoUsers).findTransferById(TX_1)).toBeNull()

    // Full match
    const dbFull = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValueOnce([baseTx]) }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { accountId: ACCT_A, userId: USER_A },
              { accountId: ACCT_B, userId: USER_B },
            ]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { accountId: ACCT_A, side: 'DEBIT', balanceAfter: '125.0000' },
              { accountId: ACCT_B, side: 'CREDIT', balanceAfter: '275.0000' },
            ]),
          }),
        }),
    } as unknown as DrizzleExecutor
    const record = await new DrizzleLedgerRepository(dbFull).findTransferById(TX_1)
    expect(record?.sourceUserId).toBe(USER_A)
    expect(record?.destinationUserId).toBe(USER_B)
    expect(record?.sourceBalanceAfter?.toDb()).toBe('125.0000')
    expect(record?.destinationBalanceAfter?.toDb()).toBe('275.0000')

    // Compensating reversal transfer (reversedTransactionId !== null) uses inverted leg sides (CREDIT source, DEBIT destination)
    const reversalTx = {
      ...baseTx,
      transactionId: TX_2,
      reversedTransactionId: TX_1,
      status: 'REVERSED' as const,
    }
    const dbReversal = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValueOnce([reversalTx]) }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { accountId: ACCT_A, userId: USER_A },
              { accountId: ACCT_B, userId: USER_B },
            ]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { accountId: ACCT_A, side: 'CREDIT', balanceAfter: '200.0000' },
              { accountId: ACCT_B, side: 'DEBIT', balanceAfter: '200.0000' },
            ]),
          }),
        }),
    } as unknown as DrizzleExecutor
    const reversalRecord = await new DrizzleLedgerRepository(dbReversal).findTransferById(TX_2)
    expect(reversalRecord?.status).toBe('REVERSED')
    expect(reversalRecord?.sourceBalanceAfter?.toDb()).toBe('200.0000')
    expect(reversalRecord?.destinationBalanceAfter?.toDb()).toBe('200.0000')

    // Zero-leg transfer -> nullable balanceAfter fields
    const dbZeroLeg = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValueOnce([baseTx]) }),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([
              { accountId: ACCT_A, userId: USER_A },
              { accountId: ACCT_B, userId: USER_B },
            ]),
          }),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValueOnce([]),
          }),
        }),
    } as unknown as DrizzleExecutor
    const zeroLegRec = await new DrizzleLedgerRepository(dbZeroLeg).findTransferById(TX_1)
    expect(zeroLegRec?.sourceBalanceAfter).toBeNull()
    expect(zeroLegRec?.destinationBalanceAfter).toBeNull()

    // DB error
    const dbErr = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockRejectedValueOnce(new Error('query boom')),
          }),
        }),
      }),
    } as unknown as DrizzleExecutor
    await expect(new DrizzleLedgerRepository(dbErr).findTransferById(TX_1)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
  })

  it('acquirePaymentIdempotencyLock executes pg_advisory_xact_lock and maps DB errors', async () => {
    const executeMock = vi
      .fn()
      .mockResolvedValueOnce(undefined) // UnitOfWork SET LOCAL lock_timeout
      .mockResolvedValueOnce(undefined) // advisory lock
      .mockRejectedValueOnce(new Error('lock failure'))
    const exec = { execute: executeMock }

    await withMockTx(exec, async (tx) => {
      const repo = new DrizzleLedgerRepository(exec as unknown as DrizzleExecutor)
      await repo.acquirePaymentIdempotencyLock(tx, USER_A, 'idem-lock-1')
      expect(executeMock).toHaveBeenCalledTimes(2)
      await expect(
        repo.acquirePaymentIdempotencyLock(tx, USER_A, 'idem-lock-2'),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })
  })

  it('hasPendingPaymentWithIdempotencyKey detects active user-scoped holds, empty results, and DB errors', async () => {
    const limitMock = vi
      .fn()
      .mockResolvedValueOnce([{ transactionId: TX_1 }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('db failure'))
    const exec = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: limitMock,
            }),
          }),
        }),
      }),
    }

    await withMockTx(exec, async (tx) => {
      const repo = new DrizzleLedgerRepository(exec as unknown as DrizzleExecutor)
      await expect(repo.hasPendingPaymentWithIdempotencyKey(tx, USER_A, 'idem-1')).resolves.toBe(
        true,
      )
      await expect(repo.hasPendingPaymentWithIdempotencyKey(tx, USER_A, 'idem-2')).resolves.toBe(
        false,
      )
      await expect(
        repo.hasPendingPaymentWithIdempotencyKey(tx, USER_A, 'idem-3'),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })
  })

  it('createPendingPaymentHold inserts ledger transaction and payment hold and wraps DB errors', async () => {
    const valuesMock = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('insert fail'))
    const exec = {
      insert: vi.fn().mockReturnValue({ values: valuesMock }),
    }
    const createdAt = new Date('2026-12-12T10:00:00.000Z')
    const input = {
      paymentId: TX_2,
      transactionId: TX_1,
      sourceAccountId: ACCT_A,
      merchantId: USER_A,
      invoiceReference: 'INV-101',
      amount: Money.fromDb('50.0000'),
      feeAmount: Money.fromDb('1.5000'),
      amlFlagged: false,
      idempotencyKey: 'idem-create',
      createdAt,
    }

    await withMockTx(exec, async (tx) => {
      const repo = new DrizzleLedgerRepository(exec as unknown as DrizzleExecutor)
      await repo.createPendingPaymentHold(tx, input)
      expect(valuesMock).toHaveBeenCalledTimes(2)
      await expect(repo.createPendingPaymentHold(tx, input)).rejects.toMatchObject({
        code: ErrorCode.ERR_TX_ROLLBACK,
      })
    })
  })

  it('activateSettlingPaymentHoldExemption executes GUC set_config and wraps DB errors', async () => {
    const executeMock = vi
      .fn()
      .mockResolvedValueOnce(undefined) // UnitOfWork SET LOCAL lock_timeout
      .mockResolvedValueOnce(undefined) // set_config happy path
      .mockRejectedValueOnce(new Error('guc error'))
    const exec = { execute: executeMock }

    const db = {
      transaction: async (callback: (tx: typeof exec) => Promise<void>) => callback(exec),
    } as unknown as DrizzleExecutor
    const config = { getOrThrow: vi.fn().mockReturnValue(5000) } as unknown as ConfigService
    const repo = new DrizzleLedgerRepository(db)

    await new DrizzleAccountsUnitOfWork(db, config).run(async (tx) => {
      await repo.activateSettlingPaymentHoldExemption(tx, TX_2)
      await expect(repo.activateSettlingPaymentHoldExemption(tx, TX_2)).rejects.toMatchObject({
        code: ErrorCode.ERR_TX_ROLLBACK,
      })
    })
  })

  it('finalizeSettledPaymentHold updates tx & hold, inserts journal legs, and handles errors', async () => {
    const settledAt = new Date('2026-12-12T10:01:00.000Z')
    const returningTxOk = vi.fn().mockResolvedValue([{ transactionId: TX_1 }])
    const returningHoldOk = vi.fn().mockResolvedValue([{ paymentId: TX_2 }])
    const glRowsOk = vi.fn().mockResolvedValue([
      { glAccountId: USER_A, glCode: GlAccountCode.MERCHANT_SETTLEMENT },
      { glAccountId: USER_B, glCode: GlAccountCode.FEE_INCOME },
    ])
    const insertValues = vi.fn().mockResolvedValue(undefined)

    const execOk = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ returning: returningTxOk }),
          }),
        })
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ returning: returningHoldOk }),
          }),
        }),
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: glRowsOk,
        }),
      }),
      insert: vi.fn().mockReturnValue({ values: insertValues }),
    }

    const legs = [
      {
        kind: 'CUSTOMER' as const,
        accountId: ACCT_A,
        side: 'DEBIT' as const,
        amount: Money.fromDb('101.5000'),
        balanceAfter: Money.fromDb('898.5000'),
      },
      {
        kind: 'GL' as const,
        glCode: GlAccountCode.MERCHANT_SETTLEMENT,
        side: 'CREDIT' as const,
        amount: Money.fromDb('100.0000'),
      },
      {
        kind: 'GL' as const,
        glCode: GlAccountCode.FEE_INCOME,
        side: 'CREDIT' as const,
        amount: Money.fromDb('1.5000'),
      },
    ]

    await withMockTx(execOk, async (tx) => {
      const repo = new DrizzleLedgerRepository(execOk as unknown as DrizzleExecutor)
      await repo.finalizeSettledPaymentHold(tx, {
        paymentId: TX_2,
        transactionId: TX_1,
        gatewayReference: 'gw_123',
        settledAt,
        legs,
      })
      expect(insertValues).toHaveBeenCalledTimes(1)
    })

    // Missing ledger transaction row -> ERR_TX_ROLLBACK
    const execNoTx = {
      update: vi.fn().mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    }
    await withMockTx(execNoTx, async (tx) => {
      const repo = new DrizzleLedgerRepository(execNoTx as unknown as DrizzleExecutor)
      await expect(
        repo.finalizeSettledPaymentHold(tx, {
          paymentId: TX_2,
          transactionId: TX_1,
          gatewayReference: 'gw_123',
          settledAt,
          legs: [],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })

    // Missing payment hold row -> ERR_TX_ROLLBACK
    const execNoHold = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ transactionId: TX_1 }]),
            }),
          }),
        })
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
    }
    await withMockTx(execNoHold, async (tx) => {
      const repo = new DrizzleLedgerRepository(execNoHold as unknown as DrizzleExecutor)
      await expect(
        repo.finalizeSettledPaymentHold(tx, {
          paymentId: TX_2,
          transactionId: TX_1,
          gatewayReference: 'gw_123',
          settledAt,
          legs: [],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })

    // Missing GL code -> ERR_TX_ROLLBACK
    const execMissingGl = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ transactionId: TX_1 }]),
            }),
          }),
        })
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ paymentId: TX_2 }]),
            }),
          }),
        }),
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
        }),
      }),
    }
    await withMockTx(execMissingGl, async (tx) => {
      const repo = new DrizzleLedgerRepository(execMissingGl as unknown as DrizzleExecutor)
      await expect(
        repo.finalizeSettledPaymentHold(tx, {
          paymentId: TX_2,
          transactionId: TX_1,
          gatewayReference: 'gw_123',
          settledAt,
          legs,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })
  })

  it('releaseFailedPaymentHold updates hold & tx and throws ERR_TX_ROLLBACK on 0 rows or DB error', async () => {
    const execOk = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ paymentId: TX_2 }]),
            }),
          }),
        })
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ transactionId: TX_1 }]),
            }),
          }),
        }),
    }
    await withMockTx(execOk, async (tx) => {
      const repo = new DrizzleLedgerRepository(execOk as unknown as DrizzleExecutor)
      await repo.releaseFailedPaymentHold(tx, {
        paymentId: TX_2,
        transactionId: TX_1,
        gatewayReference: null,
      })
    })

    const execNoHold = {
      update: vi.fn().mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    }
    await withMockTx(execNoHold, async (tx) => {
      const repo = new DrizzleLedgerRepository(execNoHold as unknown as DrizzleExecutor)
      await expect(
        repo.releaseFailedPaymentHold(tx, {
          paymentId: TX_2,
          transactionId: TX_1,
          gatewayReference: null,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })

    const execNoTx = {
      update: vi
        .fn()
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ paymentId: TX_2 }]),
            }),
          }),
        })
        .mockReturnValueOnce({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
    }
    await withMockTx(execNoTx, async (tx) => {
      const repo = new DrizzleLedgerRepository(execNoTx as unknown as DrizzleExecutor)
      await expect(
        repo.releaseFailedPaymentHold(tx, {
          paymentId: TX_2,
          transactionId: TX_1,
          gatewayReference: 'declined_ref',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ERR_TX_ROLLBACK })
    })
  })

  it('findPaymentById returns null, PENDING_SETTLEMENT without debit leg query, COMPLETED with balanceAfter, and wraps errors', async () => {
    const createdAt = new Date('2026-12-12T10:00:00.000Z')
    const settledAt = new Date('2026-12-12T10:00:02.000Z')

    const exec = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectJoin([]))
        .mockReturnValueOnce(
          makeSelectJoin([
            {
              paymentId: TX_2,
              transactionId: TX_1,
              fromAccountId: ACCT_A,
              sourceUserId: USER_A,
              merchantId: ACCT_B,
              merchantName: 'Power Grid Co',
              invoiceReference: 'INV-1',
              status: 'PENDING_SETTLEMENT',
              amount: '50.0000',
              feeAmount: '1.5000',
              amlFlagged: false,
              createdAt,
              settledAt: null,
            },
          ]),
        )
        .mockReturnValueOnce(
          makeSelectJoin([
            {
              paymentId: TX_2,
              transactionId: TX_1,
              fromAccountId: ACCT_A,
              sourceUserId: USER_A,
              merchantId: ACCT_B,
              merchantName: 'Power Grid Co',
              invoiceReference: 'INV-2',
              status: 'COMPLETED',
              amount: '100.0000',
              feeAmount: '2.0000',
              amlFlagged: false,
              createdAt,
              settledAt,
            },
          ]),
        )
        .mockReturnValueOnce(makeSelectDebit([{ balanceAfter: '398.0000' }]))
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({
            innerJoin: vi.fn().mockReturnValue({
              innerJoin: vi.fn().mockReturnValue({
                innerJoin: vi.fn().mockReturnValue({
                  where: vi.fn().mockReturnValue({
                    limit: vi.fn().mockRejectedValue(new Error('select boom')),
                  }),
                }),
              }),
            }),
          }),
        }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleLedgerRepository(exec)
    await expect(repo.findPaymentById(TX_2)).resolves.toBeNull()

    const pending = await repo.findPaymentById(TX_2)
    expect(pending).toMatchObject({
      status: 'PENDING_SETTLEMENT',
      totalAmount: Money.fromDb('51.5000'),
      balanceAfter: null,
    })

    const completed = await repo.findPaymentById(TX_2)
    expect(completed).toMatchObject({
      status: 'COMPLETED',
      totalAmount: Money.fromDb('102.0000'),
      balanceAfter: Money.fromDb('398.0000'),
    })

    await expect(repo.findPaymentById(TX_2)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
  })
})
