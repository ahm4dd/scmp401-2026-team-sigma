import { sql } from 'drizzle-orm'
import { boolean, char, check, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

import { glAccountClassEnum, ledgerSchema } from './schema.js'

/**
 * Internal chart of accounts (ADR 0012). These accounts take the other leg of
 * every posting that is not customer-to-customer: cash clearing for deposits
 * and withdrawals, merchant settlement and fee income for payments, interest
 * expense for Savings interest. They never appear in customer-facing APIs.
 * Rows are reference data created by migrations. They hold no stored balance,
 * so postings never contend on a GL row lock; a GL balance is its journal sum.
 */
export const glAccounts = ledgerSchema.table(
  'gl_accounts',
  {
    glAccountId: uuid('gl_account_id').primaryKey().defaultRandom(),
    glCode: varchar('gl_code', { length: 32 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    glClass: glAccountClassEnum('gl_class').notNull(),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_gl_accounts_gl_code').on(table.glCode),
    check('chk_gl_accounts_gl_code_format', sql`${table.glCode} ~ '^[A-Z][A-Z0-9_]*$'`),
    check('chk_gl_accounts_currency_usd', sql`${table.currency} = 'USD'`),
  ],
)

export type GlAccountRow = typeof glAccounts.$inferSelect
export type NewGlAccountRow = typeof glAccounts.$inferInsert
