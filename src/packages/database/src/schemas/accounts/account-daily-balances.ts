import { desc } from 'drizzle-orm'
import { date, index, numeric, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

import { accounts } from './accounts.js'
import { accountsSchema } from './schema.js'

export const accountDailyBalances = accountsSchema.table(
  'account_daily_balances',
  {
    dailyBalanceId: uuid('daily_balance_id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.accountId, { onDelete: 'restrict' }),
    balanceDate: date('balance_date', { mode: 'string' }).notNull(),
    minDailyBalance: numeric('min_daily_balance', { precision: 19, scale: 4 }).notNull(),
    closingBalance: numeric('closing_balance', { precision: 19, scale: 4 }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_account_daily_balances_account_date').on(table.accountId, table.balanceDate),
    index('idx_account_daily_balances_account_date_desc').on(
      table.accountId,
      desc(table.balanceDate),
    ),
  ],
)

export type AccountDailyBalanceRow = typeof accountDailyBalances.$inferSelect
export type NewAccountDailyBalanceRow = typeof accountDailyBalances.$inferInsert
