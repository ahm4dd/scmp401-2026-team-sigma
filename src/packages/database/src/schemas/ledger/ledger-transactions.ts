import { desc, sql } from 'drizzle-orm'
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  numeric,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

// oxlint-disable-next-line import/no-relative-parent-imports -- Drizzle Kit requires relative paths across schemas (Rule 03, ADR 0012)
import { accounts } from '../accounts/accounts.js'
import { merchants } from './merchants.js'
import { ledgerSchema, transactionStatusEnum, transactionTypeEnum } from './schema.js'

import type { AnyPgColumn } from 'drizzle-orm/pg-core'

export const ledgerTransactions = ledgerSchema.table(
  'ledger_transactions',
  {
    transactionId: uuid('transaction_id').primaryKey().defaultRandom(),
    // Customer accounts only; internal GL legs appear in journal_entries (ADR 0012).
    // accounts_schema and ledger_schema share one owning context, so these are physical FKs.
    sourceAccountId: uuid('source_account_id').references(() => accounts.accountId, {
      onDelete: 'restrict',
    }),
    destinationAccountId: uuid('destination_account_id'),
    merchantId: uuid('merchant_id').references(() => merchants.merchantId, {
      onDelete: 'restrict',
    }),
    // Links a compensating reversal transaction to the original immutable transaction (DR-2, ADR 0012).
    reversedTransactionId: uuid('reversed_transaction_id'),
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
    // Explicit name <= 63 bytes to avoid PostgreSQL identifier truncation.
    foreignKey({
      name: 'fk_ledger_tx_destination_account',
      columns: [table.destinationAccountId],
      foreignColumns: [accounts.accountId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_ledger_tx_reversed_tx_id',
      columns: [table.reversedTransactionId],
      foreignColumns: [table.transactionId as AnyPgColumn],
    }).onDelete('restrict'),
    uniqueIndex('uq_ledger_tx_reversed_tx_id')
      .on(table.reversedTransactionId)
      .where(sql`${table.reversedTransactionId} IS NOT NULL`),
    check('chk_ledger_transactions_amount_positive', sql`${table.amount} > 0`),
    check('chk_ledger_transactions_fee_non_negative', sql`${table.feeAmount} >= 0`),
    check('chk_ledger_transactions_currency_usd', sql`${table.currency} = 'USD'`),
    check(
      'chk_ledger_transactions_distinct_accounts',
      sql`${table.sourceAccountId} IS NULL OR ${table.destinationAccountId} IS NULL OR ${table.sourceAccountId} <> ${table.destinationAccountId}`,
    ),
    check(
      'chk_ledger_tx_reversed_not_self',
      sql`${table.reversedTransactionId} IS NULL OR ${table.reversedTransactionId} <> ${table.transactionId}`,
    ),
    check(
      'chk_ledger_tx_reversed_requires_status',
      sql`${table.reversedTransactionId} IS NULL OR ${table.status} = 'REVERSED'`,
    ),
    // Which customer accounts a type touches (api_contract.md §6.5): money enters
    // on DEPOSIT/INTEREST, leaves on WITHDRAWAL/PAYMENT, moves on TRANSFER.
    check(
      'chk_ledger_transactions_shape_by_type',
      sql`(${table.transactionType} IN ('DEPOSIT', 'INTEREST') AND ${table.sourceAccountId} IS NULL AND ${table.destinationAccountId} IS NOT NULL AND ${table.merchantId} IS NULL)
        OR (${table.transactionType} = 'WITHDRAWAL' AND ${table.sourceAccountId} IS NOT NULL AND ${table.destinationAccountId} IS NULL AND ${table.merchantId} IS NULL)
        OR (${table.transactionType} = 'TRANSFER' AND ${table.sourceAccountId} IS NOT NULL AND ${table.destinationAccountId} IS NOT NULL AND ${table.merchantId} IS NULL)
        OR (${table.transactionType} = 'PAYMENT' AND ${table.sourceAccountId} IS NOT NULL AND ${table.destinationAccountId} IS NULL AND ${table.merchantId} IS NOT NULL)`,
    ),
    // Only a payment has a PENDING_SETTLEMENT hold phase (SR-3.5).
    check(
      'chk_ledger_transactions_pending_only_payment',
      sql`${table.status} <> 'PENDING_SETTLEMENT' OR ${table.transactionType} = 'PAYMENT'`,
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
