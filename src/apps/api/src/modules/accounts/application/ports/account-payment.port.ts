import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const ACCOUNT_PAYMENT_PORT_TOKEN = Symbol('ACCOUNT_PAYMENT_PORT_TOKEN')

export type PaymentAccountStatusValue = 'ACTIVE' | 'FROZEN' | 'CLOSED'
export type PaymentTransactionStatusValue =
  | 'PENDING_SETTLEMENT'
  | 'COMPLETED'
  | 'FAILED'
  | 'REVERSED'

export interface PaymentAccountPortSnapshot {
  readonly accountId: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly status: PaymentAccountStatusValue
  readonly balance: Money
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly version: number
}

export interface PaymentMerchantPortSnapshot {
  readonly merchantId: string
  readonly merchantCode: string
  readonly name: string
  readonly category: string
  readonly feeAmount: Money
  readonly currency: 'USD'
  readonly active: boolean
}

export interface ListMerchantsPortQuery {
  readonly page: number
  readonly pageSize: number
  readonly activeOnly: boolean
  readonly category?: string
}

export interface ListMerchantsPortResult {
  readonly items: readonly PaymentMerchantPortSnapshot[]
  readonly total: number
}

export interface PaymentIdempotencyContext {
  readonly userId: string
  readonly method: string
  readonly path: string
  readonly idempotencyKey: string
  readonly requestHash: string
}

export interface PaymentIdempotencyReplayResult {
  readonly replayed: true
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
}

export interface CreatePendingPaymentHoldPortInput {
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

export interface ApplySettledPaymentPortInput {
  readonly sourceAccount: PaymentAccountPortSnapshot
  readonly newSourceBalance: Money
  readonly paymentId: string
  readonly transactionId: string
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly gatewayReference: string
  readonly settledAt: Date
  readonly idempotency: {
    readonly context: PaymentIdempotencyContext
    readonly responseStatus: number
    readonly responseBody: Record<string, unknown>
    readonly expiresAt: Date
  }
}

export interface ReleaseFailedPaymentHoldPortInput {
  readonly paymentId: string
  readonly transactionId: string
  readonly gatewayReference: string | null
}

export interface PaymentReceiptPortRecord {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly sourceUserId: string
  readonly merchantId: string
  readonly merchantName: string
  readonly invoiceReference: string
  readonly transactionType: 'PAYMENT'
  readonly status: PaymentTransactionStatusValue
  readonly amount: Money
  readonly feeAmount: Money
  readonly totalAmount: Money
  readonly currency: 'USD'
  readonly balanceAfter: Money | null
  readonly amlFlagged: boolean
  readonly createdAt: Date
  readonly settledAt: Date | null
}

/**
 * Focused cross-context port exported globally by AccountsModule for `payments/` (Rule 01,
 * ADR 0003, ADR 0007, ADR 0012). Keeps Drizzle & schema ownership encapsulated in `accounts/`.
 */
export interface AccountPaymentPort {
  executeInTransaction<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
  findIdempotencyOutsideTx(
    context: PaymentIdempotencyContext,
    now: Date,
  ): Promise<PaymentIdempotencyReplayResult | null>
  checkIdempotencyAndInFlightInTx(
    tx: TransactionContext,
    context: PaymentIdempotencyContext,
    sourceAccountId: string,
    now: Date,
  ): Promise<PaymentIdempotencyReplayResult | null>
  getEffectiveOverdraftLimit(userId: string): Promise<Money | undefined>
  lockSourceAccountForPayment(
    tx: TransactionContext,
    fromAccountId: string,
    cooldownOwnerUserId?: string,
  ): Promise<PaymentAccountPortSnapshot | null>
  findMerchantById(
    tx: TransactionContext,
    merchantId: string,
  ): Promise<PaymentMerchantPortSnapshot | null>
  getPaymentCapacityInputsInTx(
    tx: TransactionContext,
    fromAccountId: string,
    actorUserId: string,
    utcDayStart: Date,
    utcDayEnd: Date,
    includeDailyOutbound: boolean,
  ): Promise<{ readonly existingPendingHolds: Money; readonly dailyOutboundTotalUtc: Money }>
  createPendingPaymentHold(
    tx: TransactionContext,
    input: CreatePendingPaymentHoldPortInput,
  ): Promise<void>
  applySettledPayment(tx: TransactionContext, input: ApplySettledPaymentPortInput): Promise<void>
  releaseFailedPaymentHold(
    tx: TransactionContext,
    input: ReleaseFailedPaymentHoldPortInput,
  ): Promise<void>
  listMerchants(query: ListMerchantsPortQuery): Promise<ListMerchantsPortResult>
  findPaymentById(paymentId: string): Promise<PaymentReceiptPortRecord | null>
  recordStandaloneAudit(messages: readonly OutboxMessage[]): Promise<void>
}
