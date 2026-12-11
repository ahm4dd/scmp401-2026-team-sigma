import { relations } from 'drizzle-orm'

import { accountDailyBalances } from './account-daily-balances.js'
import { accounts } from './accounts.js'

export const accountsRelations = relations(accounts, ({ many }) => ({
  dailyBalances: many(accountDailyBalances),
}))

export const accountDailyBalancesRelations = relations(accountDailyBalances, ({ one }) => ({
  account: one(accounts, {
    fields: [accountDailyBalances.accountId],
    references: [accounts.accountId],
  }),
}))
