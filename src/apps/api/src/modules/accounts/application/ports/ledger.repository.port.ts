import type { GlAccountCodeValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const LEDGER_REPOSITORY_PORT_TOKEN = Symbol('LEDGER_REPOSITORY_PORT_TOKEN')

export type TransactionTypeValue = 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'PAYMENT' | 'INTEREST'
export type TransactionStatusValue = 'PENDING_SETTLEMENT' | 'COMPLETED' | 'FAILED' | 'REVERSED'
export type JournalEntrySideValue = 'DEBIT' | 'CREDIT'

export type JournalLegInput =
  | {
      readonly kind: 'CUSTOMER'
      readonly accountId: string
      readonly side: JournalEntrySideValue
      readonly amount: Money
      readonly balanceAfter: Money
    }
  | {
      readonly kind: 'GL'
      readonly glCode: GlAccountCodeValue
      readonly side: JournalEntrySideValue
      readonly amount: Money
    }

export interface PostLedgerTransactionInput {
  readonly transactionId: string
  readonly sourceAccountId: string | null
  readonly destinationAccountId: string | null
  readonly merchantId: string | null
  readonly transactionType: TransactionTypeValue
  readonly status: TransactionStatusValue
  readonly amount: Money
  readonly feeAmount: Money
  readonly referenceNote: string | null
  readonly amlFlagged: boolean
  readonly idempotencyKey: string | null
  readonly createdAt: Date
  readonly settledAt: Date | null
  readonly legs: readonly JournalLegInput[]
}

export interface TransactionHistoryRepoQuery {
  readonly scopedAccountIds?: readonly string[]
  readonly participantAccountIds?: readonly string[]
  readonly accountId?: string
  readonly transactionType?: TransactionTypeValue
  readonly status?: TransactionStatusValue
  readonly from?: Date
  readonly to?: Date
  readonly cursor?: { readonly createdAt: Date; readonly transactionId: string }
  readonly pageSize: number
}

export interface TransactionHistoryRecord {
  readonly transactionId: string
  readonly fromAccountId: string | null
  readonly toAccountId: string | null
  readonly merchantId: string | null
  readonly invoiceReference: string | null
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly currency: 'USD'
  readonly transactionType: TransactionTypeValue
  readonly status: TransactionStatusValue
  readonly referenceNote: string | null
  readonly amlFlagged: boolean
  readonly balanceAfter: Money | null
  readonly createdAt: Date
  readonly settledAt: Date | null
}

export interface TransactionHistoryRepoResult {
  readonly items: readonly TransactionHistoryRecord[]
  readonly hasMore: boolean
}

export interface TransferLedgerRecord {
  readonly transferId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly sourceUserId: string
  readonly destinationUserId: string
  readonly status: TransactionStatusValue
  readonly amount: Money
  readonly currency: 'USD'
  readonly sourceBalanceAfter: Money | null
  readonly destinationBalanceAfter: Money | null
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly createdAt: Date
}

export interface CreatePendingPaymentHoldInput {
  readonly paymentId: string
  readonly transactionId: string
  readonly sourceAccountId: string
  readonly merchantId: string
  readonly invoiceReference: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly amlFlagged: boolean
  readonly idempotencyKey: string
  readonly createdAt: Date
}

export interface FinalizeSettledPaymentHoldInput {
  readonly paymentId: string
  readonly transactionId: string
  readonly gatewayReference: string
  readonly settledAt: Date
  readonly legs: readonly JournalLegInput[]
}

export interface ReleaseFailedPaymentHoldInput {
  readonly paymentId: string
  readonly transactionId: string
  readonly gatewayReference: string | null
}

export interface PaymentReceiptLedgerRecord {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly sourceUserId: string
  readonly merchantId: string
  readonly merchantName: string
  readonly invoiceReference: string
  readonly transactionType: 'PAYMENT'
  readonly status: TransactionStatusValue
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly currency: 'USD'
  readonly balanceAfter: Money | null
  readonly amlFlagged: boolean
  readonly createdAt: Date
  readonly settledAt: Date | null
}

export interface LedgerRepositoryPort {
  getPendingHoldTotal(accountId: string, tx?: TransactionContext): Promise<Money>
  getPendingHoldTotalsForAccounts(
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, Money>>
  getDailyWithdrawalTotalUtc(
    tx: TransactionContext,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money>
  getDailyTransferTotalUtc(
    tx: TransactionContext | undefined,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money>
  getDailyOutboundTotalForUserUtc(
    tx: TransactionContext | undefined,
    userId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money>
  postTransactionWithJournal(
    tx: TransactionContext,
    input: PostLedgerTransactionInput,
  ): Promise<void>
  acquirePaymentIdempotencyLock(
    tx: TransactionContext,
    userId: string,
    idempotencyKey: string,
  ): Promise<void>
  hasPendingPaymentWithIdempotencyKey(
    tx: TransactionContext,
    userId: string,
    idempotencyKey: string,
  ): Promise<boolean>
  createPendingPaymentHold(
    tx: TransactionContext,
    input: CreatePendingPaymentHoldInput,
  ): Promise<void>
  activateSettlingPaymentHoldExemption(tx: TransactionContext, paymentId: string): Promise<void>
  finalizeSettledPaymentHold(
    tx: TransactionContext,
    input: FinalizeSettledPaymentHoldInput,
  ): Promise<void>
  releaseFailedPaymentHold(
    tx: TransactionContext,
    input: ReleaseFailedPaymentHoldInput,
  ): Promise<void>
  findPaymentById(paymentId: string): Promise<PaymentReceiptLedgerRecord | null>
  findTransactionHistory(query: TransactionHistoryRepoQuery): Promise<TransactionHistoryRepoResult>
  findTransferById(transferId: string): Promise<TransferLedgerRecord | null>
}
