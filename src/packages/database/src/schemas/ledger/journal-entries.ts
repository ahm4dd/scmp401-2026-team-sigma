import { desc, sql } from 'drizzle-orm'
import { check, index, numeric, timestamp, uuid } from 'drizzle-orm/pg-core'

import { ledgerTransactions } from './ledger-transactions.js'
import { journalEntrySideEnum, ledgerSchema } from './schema.js'

export const journalEntries = ledgerSchema.table(
  'journal_entries',
  {
    journalEntryId: uuid('journal_entry_id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => ledgerTransactions.transactionId, { onDelete: 'restrict' }),
    // Logical cross-schema reference to accounts_schema.accounts(account_id) (ADR 0003)
    accountId: uuid('account_id').notNull(),
    side: journalEntrySideEnum('side').notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 19, scale: 4 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_journal_entries_amount_positive', sql`${table.amount} > 0`),
    index('idx_journal_entries_transaction_id').on(table.transactionId),
    index('idx_journal_entries_account_created').on(
      table.accountId,
      desc(table.createdAt),
      desc(table.journalEntryId),
    ),
  ],
)

export type JournalEntryRow = typeof journalEntries.$inferSelect
export type NewJournalEntryRow = typeof journalEntries.$inferInsert
