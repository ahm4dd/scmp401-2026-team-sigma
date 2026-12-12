import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import { IDEMPOTENCY_STORE_PORT_TOKEN } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import { LEDGER_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import { getUtcDayBounds } from '@/modules/accounts/application/services/utc-date.helper.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  AccountLedgerPort,
  AccountLedgerSnapshot,
  ApplyTransferPostingInput,
  LockedTransferAccounts,
  TransferIdempotencyContext,
  TransferIdempotencyReplayResult,
  TransferPreFlightContext,
  TransferReceiptRecord,
} from '@/modules/accounts/application/ports/account-ledger.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

function toSnapshot(account: AccountAggregate): AccountLedgerSnapshot {
  return {
    accountId: account.id,
    accountNumber: account.accountNumber,
    userId: account.userId,
    accountType: account.accountType,
    status: account.status,
    currency: account.currency,
    balance: account.balance,
    overdraftLimit: account.overdraftLimit,
    minBalanceFloor: account.minBalanceFloor,
    interestRate: account.interestRate,
    freezeReasonCode: account.freezeReasonCode,
    version: account.version,
  }
}

@Injectable()
export class AccountLedgerAdapter implements AccountLedgerPort {
  constructor(
    @Inject(ACCOUNTS_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AccountsUnitOfWorkPort,
    @Inject(ACCOUNT_REPOSITORY_PORT_TOKEN)
    private readonly accountRepository: AccountRepositoryPort,
    @Inject(LEDGER_REPOSITORY_PORT_TOKEN)
    private readonly ledgerRepository: LedgerRepositoryPort,
    @Inject(IDEMPOTENCY_STORE_PORT_TOKEN)
    private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(RISK_EVALUATION_PORT_TOKEN)
    private readonly riskEvaluationPort: RiskEvaluationPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
  ) {}

  executeInTransaction<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return this.unitOfWork.run(work)
  }

  async lockAccountsForTransfer(
    tx: TransactionContext,
    sourceAccountId: string,
    destinationAccountId: string,
    cooldownOwnerUserId?: string,
  ): Promise<LockedTransferAccounts> {
    const ownerAccountIds =
      cooldownOwnerUserId === undefined
        ? []
        : await this.accountRepository.findAccountIdsByUserId(cooldownOwnerUserId, tx)

    // Deterministic ascending UUID order prevents AB-BA deadlocks (SR-3.4, ADR 0007).
    const locked = await this.accountRepository.findByIdsForUpdate(tx, [
      sourceAccountId,
      destinationAccountId,
      ...ownerAccountIds,
    ])
    const source = locked.get(sourceAccountId) ?? null
    const destination = locked.get(destinationAccountId) ?? null

    return {
      source: source ? toSnapshot(source) : null,
      destination: destination ? toSnapshot(destination) : null,
    }
  }

  async getTransferPreFlightContext(
    sourceAccountId: string,
    destinationAccountId: string,
    actorUserId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<TransferPreFlightContext> {
    const [source, destination, sourcePendingHolds, dailyTransferTotalUtc, dailyOutboundTotalUtc] =
      await Promise.all([
        this.accountRepository.findById(sourceAccountId),
        this.accountRepository.findById(destinationAccountId),
        this.ledgerRepository.getPendingHoldTotal(sourceAccountId),
        this.ledgerRepository.getDailyTransferTotalUtc(
          undefined,
          sourceAccountId,
          utcDayStart,
          utcDayEnd,
        ),
        this.ledgerRepository.getDailyOutboundTotalForUserUtc(
          undefined,
          actorUserId,
          utcDayStart,
          utcDayEnd,
        ),
      ])

    return {
      source: source ? toSnapshot(source) : null,
      destination: destination ? toSnapshot(destination) : null,
      sourcePendingHolds,
      dailyTransferTotalUtc,
      dailyOutboundTotalUtc,
    }
  }

  getPendingHoldTotal(tx: TransactionContext, accountId: string): Promise<Money> {
    return this.ledgerRepository.getPendingHoldTotal(accountId, tx)
  }

  async getEffectiveOverdraftLimit(userId: string): Promise<Money | undefined> {
    const profile = await this.riskEvaluationPort.getRiskProfileByUserId(userId)
    return profile?.currentOverdraftLimit
  }

  getDailyTransferTotalUtc(
    tx: TransactionContext,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money> {
    return this.ledgerRepository.getDailyTransferTotalUtc(tx, accountId, utcDayStart, utcDayEnd)
  }

  getDailyOutboundTotalForUserUtc(
    tx: TransactionContext,
    userId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money> {
    return this.ledgerRepository.getDailyOutboundTotalForUserUtc(tx, userId, utcDayStart, utcDayEnd)
  }

  async checkIdempotencyInTx(
    tx: TransactionContext,
    context: TransferIdempotencyContext,
    now: Date,
  ): Promise<TransferIdempotencyReplayResult | null> {
    const scope = {
      userId: context.userId,
      method: context.method,
      path: context.path,
      idempotencyKey: context.idempotencyKey,
    }
    const existing = await this.idempotencyStore.findActiveRecord(tx, scope, now)
    if (existing.found) {
      if (existing.requestHash !== context.requestHash) {
        throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
      }
      return {
        replayed: true,
        responseStatus: existing.responseStatus,
        responseBody: existing.responseBody,
      }
    }

    await this.idempotencyStore.deleteExpiredRecord(tx, scope, now)
    return null
  }

  async findIdempotencyOutsideTx(
    context: TransferIdempotencyContext,
    now: Date,
  ): Promise<TransferIdempotencyReplayResult | null> {
    const existing = await this.idempotencyStore.findActiveRecordOutsideTx(
      {
        userId: context.userId,
        method: context.method,
        path: context.path,
        idempotencyKey: context.idempotencyKey,
      },
      now,
    )
    if (!existing.found) {
      return null
    }
    if (existing.requestHash !== context.requestHash) {
      throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
    }
    return {
      replayed: true,
      responseStatus: existing.responseStatus,
      responseBody: existing.responseBody,
    }
  }

  async applyTransferPosting(
    tx: TransactionContext,
    input: ApplyTransferPostingInput,
  ): Promise<void> {
    const { source, destination } = input

    await this.accountRepository.updateBalanceAndVersion(
      tx,
      {
        id: source.accountId,
        balance: input.newSourceBalance,
        version: source.version + 1,
        updatedAt: input.occurredAt,
      },
      source.version,
    )

    await this.accountRepository.updateBalanceAndVersion(
      tx,
      {
        id: destination.accountId,
        balance: input.newDestinationBalance,
        version: destination.version + 1,
        updatedAt: input.occurredAt,
      },
      destination.version,
    )

    const { utcDateString } = getUtcDayBounds(input.occurredAt)
    await this.accountRepository.upsertDailyBalance(tx, {
      accountId: source.accountId,
      balanceDateUtc: utcDateString,
      balanceAfter: input.newSourceBalance,
      recordedAt: input.occurredAt,
    })
    await this.accountRepository.upsertDailyBalance(tx, {
      accountId: destination.accountId,
      balanceDateUtc: utcDateString,
      balanceAfter: input.newDestinationBalance,
      recordedAt: input.occurredAt,
    })

    await this.ledgerRepository.postTransactionWithJournal(tx, {
      transactionId: input.transactionId,
      sourceAccountId: source.accountId,
      destinationAccountId: destination.accountId,
      merchantId: null,
      transactionType: 'TRANSFER',
      status: 'COMPLETED',
      amount: input.amount,
      feeAmount: Money.zero(),
      referenceNote: input.referenceNote,
      amlFlagged: input.amlFlagged,
      idempotencyKey: input.idempotency?.scope.idempotencyKey ?? null,
      createdAt: input.occurredAt,
      settledAt: input.occurredAt,
      legs: [
        {
          kind: 'CUSTOMER',
          accountId: source.accountId,
          side: 'DEBIT',
          amount: input.amount,
          balanceAfter: input.newSourceBalance,
        },
        {
          kind: 'CUSTOMER',
          accountId: destination.accountId,
          side: 'CREDIT',
          amount: input.amount,
          balanceAfter: input.newDestinationBalance,
        },
      ],
    })

    if (input.idempotency !== undefined) {
      await this.idempotencyStore.saveRecord(tx, {
        ...input.idempotency.scope,
        requestHash: input.idempotency.requestHash,
        responseStatus: input.idempotency.responseStatus,
        responseBody: input.idempotency.responseBody,
        createdAt: input.occurredAt,
        expiresAt: input.idempotency.expiresAt,
      })
    }
  }

  findTransferById(transferId: string): Promise<TransferReceiptRecord | null> {
    return this.ledgerRepository.findTransferById(transferId)
  }

  async recordStandaloneAudit(messages: readonly OutboxMessage[]): Promise<void> {
    if (messages.length === 0) {
      return
    }
    await this.unitOfWork.run(async (tx) => {
      await this.outboxWriter.append(tx, messages)
    })
  }
}
