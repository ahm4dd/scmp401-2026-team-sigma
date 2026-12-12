import type { IdempotencyScope } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { AccountStatusValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const ACCOUNT_LEDGER_PORT_TOKEN = Symbol('ACCOUNT_LEDGER_PORT_TOKEN')

export interface AccountLedgerSnapshot {
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly status: AccountStatusValue
  readonly currency: 'USD'
  readonly balance: Money
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly freezeReasonCode: string | null
  readonly version: number
}

export interface TransferIdempotencyContext extends IdempotencyScope {
  readonly requestHash: string
}

export interface TransferIdempotencyReplayResult {
  readonly replayed: true
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
}

export type TransferDestinationRef =
  | { readonly kind: 'ID'; readonly accountId: string }
  | { readonly kind: 'NUMBER'; readonly accountNumber: string }

export interface LockedTransferAccounts {
  readonly source: AccountLedgerSnapshot | null
  readonly destination: AccountLedgerSnapshot | null
}

export interface TransferPreFlightContext {
  readonly source: AccountLedgerSnapshot | null
  readonly destination: AccountLedgerSnapshot | null
  readonly sourcePendingHolds: Money
  readonly dailyTransferTotalUtc: Money
  readonly dailyOutboundTotalUtc: Money
}

export interface ApplyTransferPostingInput {
  readonly source: AccountLedgerSnapshot
  readonly newSourceBalance: Money
  readonly destination: AccountLedgerSnapshot
  readonly newDestinationBalance: Money
  readonly transactionId: string
  readonly amount: Money
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly occurredAt: Date
  readonly idempotency?: {
    readonly scope: IdempotencyScope
    readonly requestHash: string
    readonly responseStatus: number
    readonly responseBody: Record<string, unknown>
    readonly expiresAt: Date
  }
}

export interface TransferReceiptRecord {
  readonly transferId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly sourceUserId: string
  readonly destinationUserId: string
  readonly status: 'PENDING_SETTLEMENT' | 'COMPLETED' | 'FAILED' | 'REVERSED'
  readonly amount: Money
  readonly currency: 'USD'
  readonly sourceBalanceAfter: Money | null
  readonly destinationBalanceAfter: Money | null
  readonly amlFlagged: boolean
  readonly referenceNote: string | null
  readonly createdAt: Date
}

/**
 * Cross-context ledger & locking port exported globally by AccountsModule
 * for transfers/ (#35) and payments/ + admin/ (#36) (ADR 0003, ADR 0007).
 */
export interface AccountLedgerPort {
  executeInTransaction<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
  lockAccountsForTransfer(
    tx: TransactionContext,
    sourceAccountId: string,
    destination: TransferDestinationRef,
    cooldownOwnerUserId?: string,
  ): Promise<LockedTransferAccounts>
  getTransferPreFlightContext(
    sourceAccountId: string,
    destination: TransferDestinationRef,
    actorUserId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<TransferPreFlightContext>
  getPendingHoldTotal(tx: TransactionContext, accountId: string): Promise<Money>
  getEffectiveOverdraftLimit(userId: string): Promise<Money | undefined>
  getDailyTransferTotalUtc(
    tx: TransactionContext,
    accountId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money>
  getDailyOutboundTotalForUserUtc(
    tx: TransactionContext,
    userId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
  ): Promise<Money>
  checkIdempotencyInTx(
    tx: TransactionContext,
    context: TransferIdempotencyContext,
    now: Date,
  ): Promise<TransferIdempotencyReplayResult | null>
  findIdempotencyOutsideTx(
    context: TransferIdempotencyContext,
    now: Date,
  ): Promise<TransferIdempotencyReplayResult | null>
  applyTransferPosting(tx: TransactionContext, input: ApplyTransferPostingInput): Promise<void>
  findTransferById(transferId: string): Promise<TransferReceiptRecord | null>
  recordStandaloneAudit(messages: readonly OutboxMessage[]): Promise<void>
}
