import { sql } from 'drizzle-orm'
import {
  boolean,
  char,
  check,
  index,
  numeric,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { ledgerSchema } from './schema.js'

export const merchants = ledgerSchema.table(
  'merchants',
  {
    merchantId: uuid('merchant_id').primaryKey().defaultRandom(),
    merchantCode: varchar('merchant_code', { length: 32 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    category: varchar('category', { length: 64 }).notNull(),
    feeAmount: numeric('fee_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_merchants_merchant_code').on(table.merchantCode),
    check('chk_merchants_fee_non_negative', sql`${table.feeAmount} >= 0`),
    check('chk_merchants_currency_usd', sql`${table.currency} = 'USD'`),
    index('idx_merchants_active')
      .on(table.isActive)
      .where(sql`${table.isActive} = true`),
  ],
)

export type MerchantRow = typeof merchants.$inferSelect
export type NewMerchantRow = typeof merchants.$inferInsert
