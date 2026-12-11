import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  numeric,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

// oxlint-disable-next-line import/no-relative-parent-imports -- Drizzle Kit requires relative paths across schemas (Rule 03, ADR 0012)
import { accounts } from '../accounts/accounts.js'
import { ledgerTransactions } from './ledger-transactions.js'
import { merchants } from './merchants.js'
import { ledgerSchema, transactionStatusEnum } from './schema.js'

export const paymentHolds = ledgerSchema.table(
  'payment_holds',
  {
    paymentId: uuid('payment_id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id').notNull(),
    // accounts_schema shares the owning context with ledger_schema: physical FK (ADR 0012)
    sourceAccountId: uuid('source_account_id')
      .notNull()
      .references(() => accounts.accountId, { onDelete: 'restrict' }),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.merchantId, { onDelete: 'restrict' }),
    invoiceReference: varchar('invoice_reference', { length: 64 }).notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    feeAmount: numeric('fee_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: transactionStatusEnum('status').notNull(),
    gatewayReference: varchar('gateway_reference', { length: 128 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_payment_holds_transaction_id').on(table.transactionId),
    // Explicit name <= 63 bytes to avoid PostgreSQL identifier truncation (F25).
    foreignKey({
      name: 'fk_payment_holds_transaction_id',
      columns: [table.transactionId],
      foreignColumns: [ledgerTransactions.transactionId],
    }).onDelete('restrict'),
    check('chk_payment_holds_amount_positive', sql`${table.amount} > 0`),
    check('chk_payment_holds_fee_non_negative', sql`${table.feeAmount} >= 0`),
    index('idx_payment_holds_source_pending')
      .on(table.sourceAccountId)
      .where(sql`${table.status} = 'PENDING_SETTLEMENT'`),
  ],
)

export type PaymentHoldRow = typeof paymentHolds.$inferSelect
export type NewPaymentHoldRow = typeof paymentHolds.$inferInsert
