import { desc, sql } from 'drizzle-orm'
import { boolean, char, check, index, numeric, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

import { merchants } from './merchants.js'
import { ledgerSchema, transactionStatusEnum, transactionTypeEnum } from './schema.js'

export const ledgerTransactions = ledgerSchema.table(
  'ledger_transactions',
  {
    transactionId: uuid('transaction_id').primaryKey().defaultRandom(),
    // Logical cross-schema references to accounts_schema.accounts(account_id) (ADR 0003)
    sourceAccountId: uuid('source_account_id'),
    destinationAccountId: uuid('destination_account_id'),
    merchantId: uuid('merchant_id').references(() => merchants.merchantId, {
      onDelete: 'restrict',
    }),
    transactionType: transactionTypeEnum('transaction_type').notNull(),
    status: transactionStatusEnum('status').notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    feeAmount: numeric('fee_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    referenceNote: varchar('reference_note', { length: 140 }),
    amlFlagged: boolean('aml_flagged').notNull().default(false),
    idempotencyKey: uuid('idempotency_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (table) => [
    check('chk_ledger_transactions_amount_positive', sql`${table.amount} > 0`),
    check('chk_ledger_transactions_fee_non_negative', sql`${table.feeAmount} >= 0`),
    check('chk_ledger_transactions_currency_usd', sql`${table.currency} = 'USD'`),
    check(
      'chk_ledger_transactions_distinct_accounts',
      sql`${table.sourceAccountId} IS NULL OR ${table.destinationAccountId} IS NULL OR ${table.sourceAccountId} <> ${table.destinationAccountId}`,
    ),
    index('idx_ledger_tx_source_type_created').on(
      table.sourceAccountId,
      table.transactionType,
      desc(table.createdAt),
    ),
    index('idx_ledger_tx_destination_created').on(
      table.destinationAccountId,
      desc(table.createdAt),
    ),
    index('idx_ledger_tx_aml_flagged')
      .on(desc(table.createdAt))
      .where(sql`${table.amlFlagged} = true`),
  ],
)

export type LedgerTransactionRow = typeof ledgerTransactions.$inferSelect
export type NewLedgerTransactionRow = typeof ledgerTransactions.$inferInsert
