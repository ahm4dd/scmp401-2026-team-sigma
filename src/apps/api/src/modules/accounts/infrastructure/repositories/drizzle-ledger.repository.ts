import { Inject, Injectable } from '@nestjs/common'
import { accounts } from '@workspace/database/accounts'
import {
  glAccounts,
  journalEntries,
  ledgerTransactions,
  merchants,
  paymentHolds,
} from '@workspace/database/ledger'
import { and, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  CreatePendingPaymentHoldInput,
  FinalizeSettledPaymentHoldInput,
  JournalLegInput,
  LedgerRepositoryPort,
  PaymentReceiptLedgerRecord,
  PostLedgerTransactionInput,
  ReleaseFailedPaymentHoldInput,
  TransactionHistoryRecord,
  TransactionHistoryRepoQuery,
  TransactionHistoryRepoResult,
  TransferLedgerRecord,
} from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { SQL } from 'drizzle-orm'

/**
 * Drizzle repository for `ledger_schema` (and `accounts_schema` ownership lookups) (ADR 0003).
 */
@Injectable()
export class DrizzleLedgerRepository implements LedgerRepositoryPort {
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

  async getPendingHoldTotal(accountId: string, tx?: TransactionContext): Promise<Money> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({
          total: sql<string>`COALESCE(SUM(${paymentHolds.amount} + ${paymentHolds.feeAmount}), 0)::numeric(19,4)`,
        })
        .from(paymentHolds)
        .where(
          and(
            eq(paymentHolds.sourceAccountId, accountId),
            eq(paymentHolds.status, 'PENDING_SETTLEMENT'),
          ),
        )
      return Money.fromDb(row?.total ?? '0.0000')
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async getPendingHoldTotalsForAccounts(
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, Money>> {
    const result = new Map<string, Money>()
    if (accountIds.length === 0) {
      return result
    }
    const db = this.#executor()
    try {
      const rows = await db
        .select({
          accountId: paymentHolds.sourceAccountId,
          total: sql<string>`COALESCE(SUM(${paymentHolds.amount} + ${paymentHolds.feeAmount}), 0)::numeric(19,4)`,
        })
        .from(paymentHolds)
        .where(
          and(
            inArray(paymentHolds.sourceAccountId, [...accountIds]),
            eq(paymentHolds.status, 'PENDING_SETTLEMENT'),
          ),
        )
        .groupBy(paymentHolds.sourceAccountId)

      for (const row of rows) {
        result.set(row.accountId, Money.fromDb(row.total))
      }
      return result
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async getDailyWithdrawalTotalUtc(
    tx: TransactionContext,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({
          total: sql<string>`COALESCE(SUM(${ledgerTransactions.amount}), 0)::numeric(19,4)`,
        })
        .from(ledgerTransactions)
        .where(
          and(
            eq(ledgerTransactions.sourceAccountId, accountId),
            eq(ledgerTransactions.transactionType, 'WITHDRAWAL'),
            eq(ledgerTransactions.status, 'COMPLETED'),
            gte(ledgerTransactions.createdAt, utcDayStart),
            lt(ledgerTransactions.createdAt, utcDayEnd),
          ),
        )
      return Money.fromDb(row?.total ?? '0.0000')
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async getDailyTransferTotalUtc(
    tx: TransactionContext | undefined,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({
          total: sql<string>`COALESCE(SUM(${ledgerTransactions.amount}), 0)::numeric(19,4)`,
        })
        .from(ledgerTransactions)
        .where(
          and(
            eq(ledgerTransactions.sourceAccountId, accountId),
            eq(ledgerTransactions.transactionType, 'TRANSFER'),
            eq(ledgerTransactions.status, 'COMPLETED'),
            gte(ledgerTransactions.createdAt, utcDayStart),
            lt(ledgerTransactions.createdAt, utcDayEnd),
          ),
        )
      return Money.fromDb(row?.total ?? '0.0000')
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async getDailyOutboundTotalForUserUtc(
    tx: TransactionContext | undefined,
    userId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({
          total: sql<string>`COALESCE(SUM(${ledgerTransactions.amount}), 0)::numeric(19,4)`,
        })
        .from(ledgerTransactions)
        .innerJoin(accounts, eq(ledgerTransactions.sourceAccountId, accounts.accountId))
        .where(
          and(
            eq(accounts.userId, userId),
            inArray(ledgerTransactions.transactionType, ['TRANSFER', 'PAYMENT']),
            inArray(ledgerTransactions.status, ['COMPLETED', 'PENDING_SETTLEMENT']),
            gte(ledgerTransactions.createdAt, utcDayStart),
            lt(ledgerTransactions.createdAt, utcDayEnd),
          ),
        )
      return Money.fromDb(row?.total ?? '0.0000')
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async postTransactionWithJournal(
    tx: TransactionContext,
    input: PostLedgerTransactionInput,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      const glIdByCode = await this.#resolveGlAccountIds(db, input.legs)

      await db.insert(ledgerTransactions).values({
        transactionId: input.transactionId,
        sourceAccountId: input.sourceAccountId,
        destinationAccountId: input.destinationAccountId,
        merchantId: input.merchantId,
        transactionType: input.transactionType,
        status: input.status,
        amount: input.amount.toDb(),
        feeAmount: input.feeAmount.toDb(),
        currency: 'USD',
        referenceNote: input.referenceNote,
        amlFlagged: input.amlFlagged,
        idempotencyKey: input.idempotencyKey,
        createdAt: input.createdAt,
        settledAt: input.settledAt,
      })

      if (input.legs.length > 0) {
        await this.#insertJournalLegs(
          db,
          input.transactionId,
          input.createdAt,
          input.legs,
          glIdByCode,
        )
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async acquirePaymentIdempotencyLock(
    tx: TransactionContext,
    userId: string,
    idempotencyKey: string,
  ): Promise<void> {
    const db = this.#executor(tx)
    const lockName = `sigma.payment.idemp:${userId}:${idempotencyKey}`
    try {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockName}, 0))`)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async hasPendingPaymentWithIdempotencyKey(
    tx: TransactionContext,
    userId: string,
    idempotencyKey: string,
  ): Promise<boolean> {
    const db = this.#executor(tx)
    try {
      const [row] = await db
        .select({ transactionId: ledgerTransactions.transactionId })
        .from(ledgerTransactions)
        .innerJoin(accounts, eq(ledgerTransactions.sourceAccountId, accounts.accountId))
        .where(
          and(
            eq(accounts.userId, userId),
            eq(ledgerTransactions.transactionType, 'PAYMENT'),
            eq(ledgerTransactions.status, 'PENDING_SETTLEMENT'),
            eq(ledgerTransactions.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1)
      return row !== undefined
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async createPendingPaymentHold(
    tx: TransactionContext,
    input: CreatePendingPaymentHoldInput,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      // Zero journal_entries during PENDING_SETTLEMENT phase (ADR 0007, ADR 0012).
      await db.insert(ledgerTransactions).values({
        transactionId: input.transactionId,
        sourceAccountId: input.sourceAccountId,
        destinationAccountId: null,
        merchantId: input.merchantId,
        transactionType: 'PAYMENT',
        status: 'PENDING_SETTLEMENT',
        amount: input.amount.toDb(),
        feeAmount: input.feeAmount.toDb(),
        currency: 'USD',
        referenceNote: input.invoiceReference,
        amlFlagged: input.amlFlagged,
        idempotencyKey: input.idempotencyKey,
        createdAt: input.createdAt,
        settledAt: null,
      })

      await db.insert(paymentHolds).values({
        paymentId: input.paymentId,
        transactionId: input.transactionId,
        sourceAccountId: input.sourceAccountId,
        merchantId: input.merchantId,
        invoiceReference: input.invoiceReference,
        amount: input.amount.toDb(),
        feeAmount: input.feeAmount.toDb(),
        status: 'PENDING_SETTLEMENT',
        gatewayReference: null,
        createdAt: input.createdAt,
        settledAt: null,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async activateSettlingPaymentHoldExemption(
    tx: TransactionContext,
    paymentId: string,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      await db.execute(sql`SELECT set_config('sigma.settling_payment_hold_id', ${paymentId}, true)`)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async finalizeSettledPaymentHold(
    tx: TransactionContext,
    input: FinalizeSettledPaymentHoldInput,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      const updatedTx = await db
        .update(ledgerTransactions)
        .set({
          status: 'COMPLETED',
          settledAt: input.settledAt,
        })
        .where(
          and(
            eq(ledgerTransactions.transactionId, input.transactionId),
            eq(ledgerTransactions.status, 'PENDING_SETTLEMENT'),
          ),
        )
        .returning({ transactionId: ledgerTransactions.transactionId })

      if (updatedTx.length !== 1) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }

      const updatedHold = await db
        .update(paymentHolds)
        .set({
          status: 'COMPLETED',
          gatewayReference: input.gatewayReference,
          settledAt: input.settledAt,
        })
        .where(
          and(
            eq(paymentHolds.paymentId, input.paymentId),
            eq(paymentHolds.status, 'PENDING_SETTLEMENT'),
          ),
        )
        .returning({ paymentId: paymentHolds.paymentId })

      if (updatedHold.length !== 1) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }

      const glIdByCode = await this.#resolveGlAccountIds(db, input.legs)
      await this.#insertJournalLegs(
        db,
        input.transactionId,
        input.settledAt,
        input.legs,
        glIdByCode,
      )
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async releaseFailedPaymentHold(
    tx: TransactionContext,
    input: ReleaseFailedPaymentHoldInput,
  ): Promise<void> {
    const db = this.#executor(tx)
    try {
      const updatedHold = await db
        .update(paymentHolds)
        .set({
          status: 'FAILED',
          gatewayReference: input.gatewayReference,
          settledAt: null,
        })
        .where(
          and(
            eq(paymentHolds.paymentId, input.paymentId),
            eq(paymentHolds.status, 'PENDING_SETTLEMENT'),
          ),
        )
        .returning({ paymentId: paymentHolds.paymentId })

      if (updatedHold.length !== 1) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }

      const updatedTx = await db
        .update(ledgerTransactions)
        .set({
          status: 'FAILED',
          settledAt: null,
        })
        .where(
          and(
            eq(ledgerTransactions.transactionId, input.transactionId),
            eq(ledgerTransactions.status, 'PENDING_SETTLEMENT'),
          ),
        )
        .returning({ transactionId: ledgerTransactions.transactionId })

      if (updatedTx.length !== 1) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findPaymentById(paymentId: string): Promise<PaymentReceiptLedgerRecord | null> {
    const db = this.#executor()
    try {
      const [row] = await db
        .select({
          paymentId: paymentHolds.paymentId,
          transactionId: paymentHolds.transactionId,
          fromAccountId: paymentHolds.sourceAccountId,
          sourceUserId: accounts.userId,
          merchantId: paymentHolds.merchantId,
          merchantName: merchants.name,
          invoiceReference: paymentHolds.invoiceReference,
          status: paymentHolds.status,
          amount: paymentHolds.amount,
          feeAmount: paymentHolds.feeAmount,
          amlFlagged: ledgerTransactions.amlFlagged,
          createdAt: paymentHolds.createdAt,
          settledAt: paymentHolds.settledAt,
        })
        .from(paymentHolds)
        .innerJoin(accounts, eq(paymentHolds.sourceAccountId, accounts.accountId))
        .innerJoin(merchants, eq(paymentHolds.merchantId, merchants.merchantId))
        .innerJoin(
          ledgerTransactions,
          eq(paymentHolds.transactionId, ledgerTransactions.transactionId),
        )
        .where(eq(paymentHolds.paymentId, paymentId))
        .limit(1)

      if (!row) {
        return null
      }

      let balanceAfter: Money | null = null
      if (row.status === 'COMPLETED') {
        const [debitLeg] = await db
          .select({ balanceAfter: journalEntries.balanceAfter })
          .from(journalEntries)
          .where(
            and(
              eq(journalEntries.transactionId, row.transactionId),
              eq(journalEntries.accountId, row.fromAccountId),
              eq(journalEntries.side, 'DEBIT'),
            ),
          )
          .limit(1)

        if (debitLeg?.balanceAfter !== null && debitLeg?.balanceAfter !== undefined) {
          balanceAfter = Money.fromDb(debitLeg.balanceAfter)
        }
      }

      const amount = Money.fromDb(row.amount)
      const feeAmount = Money.fromDb(row.feeAmount)

      return {
        paymentId: row.paymentId,
        transactionId: row.transactionId,
        fromAccountId: row.fromAccountId,
        sourceUserId: row.sourceUserId,
        merchantId: row.merchantId,
        merchantName: row.merchantName,
        invoiceReference: row.invoiceReference,
        transactionType: 'PAYMENT',
        status: row.status,
        amount,
        feeAmount,
        totalAmount: amount.plus(feeAmount).roundToStorage(),
        currency: 'USD',
        balanceAfter,
        amlFlagged: row.amlFlagged,
        createdAt: row.createdAt,
        settledAt: row.settledAt,
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findTransactionHistory(
    query: TransactionHistoryRepoQuery,
  ): Promise<TransactionHistoryRepoResult> {
    const db = this.#executor()
    const conditions: SQL[] = []

    if (query.accountId !== undefined) {
      const matchAccount = or(
        eq(ledgerTransactions.sourceAccountId, query.accountId),
        eq(ledgerTransactions.destinationAccountId, query.accountId),
      )
      if (matchAccount) {
        conditions.push(matchAccount)
      }
    } else if (query.scopedAccountIds !== undefined && query.scopedAccountIds.length > 0) {
      const scopedIds = [...query.scopedAccountIds]
      const matchScope = or(
        inArray(ledgerTransactions.sourceAccountId, scopedIds),
        inArray(ledgerTransactions.destinationAccountId, scopedIds),
      )
      if (matchScope) {
        conditions.push(matchScope)
      }
    }

    if (query.transactionType !== undefined) {
      conditions.push(eq(ledgerTransactions.transactionType, query.transactionType))
    }
    if (query.status !== undefined) {
      conditions.push(eq(ledgerTransactions.status, query.status))
    }
    if (query.from !== undefined) {
      conditions.push(gte(ledgerTransactions.createdAt, query.from))
    }
    if (query.to !== undefined) {
      conditions.push(lte(ledgerTransactions.createdAt, query.to))
    }
    if (query.cursor !== undefined) {
      const cursorCondition = or(
        lt(ledgerTransactions.createdAt, query.cursor.createdAt),
        and(
          eq(ledgerTransactions.createdAt, query.cursor.createdAt),
          lt(ledgerTransactions.transactionId, query.cursor.transactionId),
        ),
      )
      if (cursorCondition) {
        conditions.push(cursorCondition)
      }
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined

    try {
      const rows = await db
        .select({
          transactionId: ledgerTransactions.transactionId,
          sourceAccountId: ledgerTransactions.sourceAccountId,
          destinationAccountId: ledgerTransactions.destinationAccountId,
          merchantId: ledgerTransactions.merchantId,
          invoiceReference: paymentHolds.invoiceReference,
          amount: ledgerTransactions.amount,
          feeAmount: ledgerTransactions.feeAmount,
          transactionType: ledgerTransactions.transactionType,
          status: ledgerTransactions.status,
          referenceNote: ledgerTransactions.referenceNote,
          amlFlagged: ledgerTransactions.amlFlagged,
          createdAt: ledgerTransactions.createdAt,
          settledAt: ledgerTransactions.settledAt,
        })
        .from(ledgerTransactions)
        .leftJoin(paymentHolds, eq(ledgerTransactions.transactionId, paymentHolds.transactionId))
        .where(whereClause)
        .orderBy(desc(ledgerTransactions.createdAt), desc(ledgerTransactions.transactionId))
        .limit(query.pageSize + 1)

      const hasMore = rows.length > query.pageSize
      const pageRows = hasMore ? rows.slice(0, query.pageSize) : rows

      if (pageRows.length === 0) {
        return { items: [], hasMore: false }
      }

      const txIds = pageRows.map((row) => row.transactionId)
      const legRows = await db
        .select({
          transactionId: journalEntries.transactionId,
          accountId: journalEntries.accountId,
          side: journalEntries.side,
          balanceAfter: journalEntries.balanceAfter,
        })
        .from(journalEntries)
        .where(inArray(journalEntries.transactionId, txIds))

      const legsByTx = new Map<string, typeof legRows>()
      for (const leg of legRows) {
        if (leg.accountId === null) {
          continue
        }
        const existing = legsByTx.get(leg.transactionId)
        if (existing) {
          existing.push(leg)
        } else {
          legsByTx.set(leg.transactionId, [leg])
        }
      }

      const scopedSet = query.scopedAccountIds ? new Set(query.scopedAccountIds) : undefined
      const participantSet = query.participantAccountIds
        ? new Set(query.participantAccountIds)
        : undefined
      const items: TransactionHistoryRecord[] = pageRows.map((row) => {
        const txLegs = legsByTx.get(row.transactionId) ?? []
        const selectedLeg = this.#pickBalanceLeg(txLegs, query.accountId, scopedSet, participantSet)
        const amount = Money.fromDb(row.amount)
        const feeAmount = Money.fromDb(row.feeAmount)

        return {
          transactionId: row.transactionId,
          fromAccountId: row.sourceAccountId,
          toAccountId: row.destinationAccountId,
          merchantId: row.merchantId,
          invoiceReference: row.invoiceReference ?? null,
          amount,
          feeAmount,
          totalAmount: amount.plus(feeAmount).roundToStorage(),
          currency: 'USD',
          transactionType: row.transactionType,
          status: row.status,
          referenceNote: row.referenceNote,
          amlFlagged: row.amlFlagged,
          balanceAfter:
            selectedLeg?.balanceAfter !== null && selectedLeg?.balanceAfter !== undefined
              ? Money.fromDb(selectedLeg.balanceAfter)
              : null,
          createdAt: row.createdAt,
          settledAt: row.settledAt,
        }
      })

      return { items, hasMore }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findTransferById(transferId: string): Promise<TransferLedgerRecord | null> {
    const db = this.#executor()
    try {
      const [txRow] = await db
        .select()
        .from(ledgerTransactions)
        .where(
          and(
            eq(ledgerTransactions.transactionId, transferId),
            eq(ledgerTransactions.transactionType, 'TRANSFER'),
          ),
        )
        .limit(1)

      if (!txRow || txRow.sourceAccountId === null || txRow.destinationAccountId === null) {
        return null
      }

      const [accountRows, legRows] = await Promise.all([
        db
          .select({ accountId: accounts.accountId, userId: accounts.userId })
          .from(accounts)
          .where(inArray(accounts.accountId, [txRow.sourceAccountId, txRow.destinationAccountId])),
        db
          .select({
            accountId: journalEntries.accountId,
            side: journalEntries.side,
            balanceAfter: journalEntries.balanceAfter,
          })
          .from(journalEntries)
          .where(eq(journalEntries.transactionId, transferId)),
      ])

      const userByAccount = new Map(accountRows.map((a) => [a.accountId, a.userId]))
      const sourceUserId = userByAccount.get(txRow.sourceAccountId)
      const destinationUserId = userByAccount.get(txRow.destinationAccountId)
      if (!sourceUserId || !destinationUserId) {
        return null
      }

      const isReversal =
        typeof txRow.reversedTransactionId === 'string' && txRow.reversedTransactionId.length > 0
      const sourceExpectedSide = isReversal ? 'CREDIT' : 'DEBIT'
      const destinationExpectedSide = isReversal ? 'DEBIT' : 'CREDIT'

      const sourceLeg = legRows.find(
        (leg) => leg.accountId === txRow.sourceAccountId && leg.side === sourceExpectedSide,
      )
      const destinationLeg = legRows.find(
        (leg) =>
          leg.accountId === txRow.destinationAccountId && leg.side === destinationExpectedSide,
      )

      return {
        transferId: txRow.transactionId,
        transactionId: txRow.transactionId,
        fromAccountId: txRow.sourceAccountId,
        toAccountId: txRow.destinationAccountId,
        sourceUserId,
        destinationUserId,
        status: txRow.status,
        amount: Money.fromDb(txRow.amount),
        currency: 'USD',
        sourceBalanceAfter:
          sourceLeg?.balanceAfter !== null && sourceLeg?.balanceAfter !== undefined
            ? Money.fromDb(sourceLeg.balanceAfter)
            : null,
        destinationBalanceAfter:
          destinationLeg?.balanceAfter !== null && destinationLeg?.balanceAfter !== undefined
            ? Money.fromDb(destinationLeg.balanceAfter)
            : null,
        amlFlagged: txRow.amlFlagged,
        referenceNote: txRow.referenceNote,
        createdAt: txRow.createdAt,
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async #resolveGlAccountIds(
    db: DrizzleExecutor,
    legs: readonly JournalLegInput[],
  ): Promise<ReadonlyMap<string, string>> {
    const glCodes = [
      ...new Set(
        legs
          .filter((leg): leg is Extract<typeof leg, { kind: 'GL' }> => leg.kind === 'GL')
          .map((leg) => leg.glCode),
      ),
    ]
    const glIdByCode = new Map<string, string>()
    if (glCodes.length === 0) {
      return glIdByCode
    }
    const glRows = await db
      .select({
        glAccountId: glAccounts.glAccountId,
        glCode: glAccounts.glCode,
      })
      .from(glAccounts)
      .where(inArray(glAccounts.glCode, glCodes))

    for (const row of glRows) {
      glIdByCode.set(row.glCode, row.glAccountId)
    }
    if (glIdByCode.size !== glCodes.length) {
      throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
    }
    return glIdByCode
  }

  async #insertJournalLegs(
    db: DrizzleExecutor,
    transactionId: string,
    createdAt: Date,
    legs: readonly JournalLegInput[],
    glIdByCode: ReadonlyMap<string, string>,
  ): Promise<void> {
    if (legs.length === 0) {
      return
    }
    await db.insert(journalEntries).values(
      legs.map((leg) =>
        leg.kind === 'CUSTOMER'
          ? {
              transactionId,
              accountId: leg.accountId,
              glAccountId: null,
              side: leg.side,
              amount: leg.amount.toDb(),
              balanceAfter: leg.balanceAfter.toDb(),
              createdAt,
            }
          : {
              transactionId,
              accountId: null,
              glAccountId: glIdByCode.get(leg.glCode) ?? null,
              side: leg.side,
              amount: leg.amount.toDb(),
              balanceAfter: null,
              createdAt,
            },
      ),
    )
  }

  #pickBalanceLeg<
    T extends { readonly accountId: string | null; readonly side: 'DEBIT' | 'CREDIT' },
  >(
    legs: readonly T[],
    accountId?: string,
    scopedSet?: ReadonlySet<string>,
    participantSet?: ReadonlySet<string>,
  ): T | undefined {
    if (participantSet !== undefined) {
      const ownLegs = legs.filter(
        (leg) => leg.accountId !== null && participantSet.has(leg.accountId),
      )
      if (accountId !== undefined) {
        return ownLegs.find((leg) => leg.accountId === accountId)
      }
      return ownLegs.find((leg) => leg.side === 'DEBIT') ?? ownLegs[0]
    }
    if (accountId !== undefined) {
      return legs.find((leg) => leg.accountId === accountId)
    }
    if (scopedSet !== undefined) {
      const ownedLegs = legs.filter((leg) => leg.accountId !== null && scopedSet.has(leg.accountId))
      return ownedLegs.find((leg) => leg.side === 'DEBIT') ?? ownedLegs[0]
    }
    return undefined
  }
}
