import { desc, sql } from 'drizzle-orm'
import { check, foreignKey, index, numeric, timestamp, uuid } from 'drizzle-orm/pg-core'

// oxlint-disable-next-line import/no-relative-parent-imports -- Drizzle Kit requires relative paths across schemas (Rule 03, ADR 0012)
import { accounts } from '../accounts/accounts.js'
import { glAccounts } from './gl-accounts.js'
import { ledgerTransactions } from './ledger-transactions.js'
import { journalEntrySideEnum, ledgerSchema } from './schema.js'

/**
 * One leg of a double-entry posting (DR-2, ADR 0012). A leg names exactly one
 * account: a customer account (accounts_schema, same owning context, so a
 * physical FK) or an internal GL account. Customer legs carry balance_after;
 * GL legs do not, because GL accounts hold no stored balance.
 *
 * Sign convention (bank's books): customer accounts are liabilities, so a
 * CREDIT raises the customer balance and a DEBIT lowers it:
 *   balance = Σ credits − Σ debits.
 */
export const journalEntries = ledgerSchema.table(
  'journal_entries',
  {
    journalEntryId: uuid('journal_entry_id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id').notNull(),
    accountId: uuid('account_id').references(() => accounts.accountId, { onDelete: 'restrict' }),
    glAccountId: uuid('gl_account_id').references(() => glAccounts.glAccountId, {
      onDelete: 'restrict',
    }),
    side: journalEntrySideEnum('side').notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 19, scale: 4 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Explicit name <= 63 bytes to avoid PostgreSQL identifier truncation (F25).
    foreignKey({
      name: 'fk_journal_entries_transaction_id',
      columns: [table.transactionId],
      foreignColumns: [ledgerTransactions.transactionId],
    }).onDelete('restrict'),
    check('chk_journal_entries_amount_positive', sql`${table.amount} > 0`),
    check(
      'chk_journal_entries_exactly_one_account',
      sql`num_nonnulls(${table.accountId}, ${table.glAccountId}) = 1`,
    ),
    check(
      'chk_journal_entries_balance_after_customer_only',
      sql`(${table.accountId} IS NULL) = (${table.balanceAfter} IS NULL)`,
    ),
    index('idx_journal_entries_transaction_id').on(table.transactionId),
    index('idx_journal_entries_account_created').on(
      table.accountId,
      desc(table.createdAt),
      desc(table.journalEntryId),
    ),
    index('idx_journal_entries_gl_account_created')
      .on(table.glAccountId, desc(table.createdAt))
      .where(sql`${table.glAccountId} IS NOT NULL`),
  ],
)

export type JournalEntryRow = typeof journalEntries.$inferSelect
export type NewJournalEntryRow = typeof journalEntries.$inferInsert
