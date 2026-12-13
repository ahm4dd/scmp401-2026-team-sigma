import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import { IDEMPOTENCY_STORE_PORT_TOKEN } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import { LEDGER_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import { MERCHANT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/merchant.repository.port.js'
import {
  checkIdempotencyInTxWithStore,
  findIdempotencyOutsideTxWithStore,
} from '@/modules/accounts/application/services/idempotency-check.helper.js'
import { getUtcDayBounds } from '@/modules/accounts/application/services/utc-date.helper.js'
import { GlAccountCode } from '@/modules/accounts/domain/accounts.constants.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  AccountPaymentPort,
  ApplySettledPaymentPortInput,
  CreatePendingPaymentHoldPortInput,
  ListMerchantsPortQuery,
  ListMerchantsPortResult,
  PaymentAccountPortSnapshot,
  PaymentIdempotencyContext,
  PaymentIdempotencyReplayResult,
  PaymentMerchantPortSnapshot,
  PaymentReceiptPortRecord,
  ReleaseFailedPaymentHoldPortInput,
} from '@/modules/accounts/application/ports/account-payment.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type {
  JournalLegInput,
  LedgerRepositoryPort,
} from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { MerchantRepositoryPort } from '@/modules/accounts/application/ports/merchant.repository.port.js'
import type { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

function toPaymentAccountSnapshot(account: AccountAggregate): PaymentAccountPortSnapshot {
  return {
    accountId: account.id,
    userId: account.userId,
    accountType: account.accountType,
    status: account.status,
    balance: account.balance,
    overdraftLimit: account.overdraftLimit,
    minBalanceFloor: account.minBalanceFloor,
    version: account.version,
  }
}

@Injectable()
export class AccountPaymentAdapter implements AccountPaymentPort {
  constructor(
    @Inject(ACCOUNTS_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AccountsUnitOfWorkPort,
    @Inject(ACCOUNT_REPOSITORY_PORT_TOKEN)
    private readonly accountRepository: AccountRepositoryPort,
    @Inject(LEDGER_REPOSITORY_PORT_TOKEN)
    private readonly ledgerRepository: LedgerRepositoryPort,
    @Inject(MERCHANT_REPOSITORY_PORT_TOKEN)
    private readonly merchantRepository: MerchantRepositoryPort,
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

  findIdempotencyOutsideTx(
    context: PaymentIdempotencyContext,
    now: Date,
  ): Promise<PaymentIdempotencyReplayResult | null> {
    return findIdempotencyOutsideTxWithStore(this.idempotencyStore, context, now)
  }

  async checkIdempotencyAndInFlightInTx(
    tx: TransactionContext,
    context: PaymentIdempotencyContext,
    now: Date,
  ): Promise<PaymentIdempotencyReplayResult | null> {
    await this.ledgerRepository.acquirePaymentIdempotencyLock(
      tx,
      context.userId,
      context.idempotencyKey,
    )

    const replay = await checkIdempotencyInTxWithStore(this.idempotencyStore, tx, context, now)
    if (replay !== null) {
      return replay
    }

    const hasInFlight = await this.ledgerRepository.hasPendingPaymentWithIdempotencyKey(
      tx,
      context.userId,
      context.idempotencyKey,
    )
    if (hasInFlight) {
      throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
    }

    return null
  }

  async getEffectiveOverdraftLimit(userId: string): Promise<Money | undefined> {
    const profile = await this.riskEvaluationPort.getRiskProfileByUserId(userId)
    return profile?.currentOverdraftLimit
  }

  async lockSourceAccountForPayment(
    tx: TransactionContext,
    fromAccountId: string,
    cooldownOwnerUserId?: string,
  ): Promise<PaymentAccountPortSnapshot | null> {
    const ownerAccountIds =
      cooldownOwnerUserId === undefined
        ? []
        : await this.accountRepository.findAccountIdsByUserId(cooldownOwnerUserId, tx)

    // Ordered ascending UUID locking prevents deadlocks across concurrent requests (ADR 0007).
    const locked = await this.accountRepository.findByIdsForUpdate(tx, [
      fromAccountId,
      ...ownerAccountIds,
    ])
    const account = locked.get(fromAccountId)
    return account ? toPaymentAccountSnapshot(account) : null
  }

  findMerchantById(
    tx: TransactionContext,
    merchantId: string,
  ): Promise<PaymentMerchantPortSnapshot | null> {
    return this.merchantRepository.findById(merchantId, tx)
  }

  async getPaymentCapacityInputsInTx(
    tx: TransactionContext,
    fromAccountId: string,
    actorUserId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
    includeDailyOutbound: boolean,
  ): Promise<{ readonly existingPendingHolds: Money; readonly dailyOutboundTotalUtc: Money }> {
    // Sequential awaits inside an open Drizzle transaction avoid pg query-pipelining issues.
    const existingPendingHolds = await this.ledgerRepository.getPendingHoldTotal(fromAccountId, tx)
    const dailyOutboundTotalUtc = includeDailyOutbound
      ? await this.ledgerRepository.getDailyOutboundTotalForUserUtc(
          tx,
          actorUserId,
          utcDayStart,
          utcDayEnd,
        )
      : Money.zero()

    return { existingPendingHolds, dailyOutboundTotalUtc }
  }

  createPendingPaymentHold(
    tx: TransactionContext,
    input: CreatePendingPaymentHoldPortInput,
  ): Promise<void> {
    return this.ledgerRepository.createPendingPaymentHold(tx, input)
  }

  async applySettledPayment(
    tx: TransactionContext,
    input: ApplySettledPaymentPortInput,
  ): Promise<void> {
    // 1. Arm single-use forced-post exemption BEFORE updating accounts.balance (ADR 0007 #103).
    await this.ledgerRepository.activateSettlingPaymentHoldExemption(tx, input.paymentId)

    // 2. Deduct P + Fee while payment_hold is still PENDING_SETTLEMENT for the BEFORE UPDATE trigger.
    await this.accountRepository.updateBalanceAndVersion(
      tx,
      {
        id: input.sourceAccount.accountId,
        balance: input.newSourceBalance,
        version: input.sourceAccount.version + 1,
        updatedAt: input.settledAt,
      },
      input.sourceAccount.version,
    )

    // 3. Maintain UTC daily balance tracking.
    const { utcDateString } = getUtcDayBounds(input.settledAt)
    await this.accountRepository.upsertDailyBalance(tx, {
      accountId: input.sourceAccount.accountId,
      balanceDateUtc: utcDateString,
      balanceAfter: input.newSourceBalance,
      recordedAt: input.settledAt,
    })

    // 4. Transition ledger + hold -> COMPLETED and post balanced double-entry journal legs (ADR 0012).
    const legs: JournalLegInput[] = [
      {
        kind: 'CUSTOMER',
        accountId: input.sourceAccount.accountId,
        side: 'DEBIT',
        amount: input.totalAmount,
        balanceAfter: input.newSourceBalance,
      },
      {
        kind: 'GL',
        glCode: GlAccountCode.MERCHANT_SETTLEMENT,
        side: 'CREDIT',
        amount: input.amount,
      },
    ]

    if (input.feeAmount.gt(Money.zero())) {
      legs.push({
        kind: 'GL',
        glCode: GlAccountCode.FEE_INCOME,
        side: 'CREDIT',
        amount: input.feeAmount,
      })
    }

    await this.ledgerRepository.finalizeSettledPaymentHold(tx, {
      paymentId: input.paymentId,
      transactionId: input.transactionId,
      gatewayReference: input.gatewayReference,
      settledAt: input.settledAt,
      legs,
    })

    // 5. Commit durable 201 idempotency response in the same transaction (ADR 0004).
    await this.idempotencyStore.saveRecord(tx, {
      userId: input.idempotency.context.userId,
      method: input.idempotency.context.method,
      path: input.idempotency.context.path,
      idempotencyKey: input.idempotency.context.idempotencyKey,
      requestHash: input.idempotency.context.requestHash,
      responseStatus: input.idempotency.responseStatus,
      responseBody: input.idempotency.responseBody,
      createdAt: input.settledAt,
      expiresAt: input.idempotency.expiresAt,
    })
  }

  releaseFailedPaymentHold(
    tx: TransactionContext,
    input: ReleaseFailedPaymentHoldPortInput,
  ): Promise<void> {
    return this.ledgerRepository.releaseFailedPaymentHold(tx, input)
  }

  listMerchants(query: ListMerchantsPortQuery): Promise<ListMerchantsPortResult> {
    return this.merchantRepository.findPaginated(query)
  }

  findPaymentById(paymentId: string): Promise<PaymentReceiptPortRecord | null> {
    return this.ledgerRepository.findPaymentById(paymentId)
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
