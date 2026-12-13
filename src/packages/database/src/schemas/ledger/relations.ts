import { relations } from 'drizzle-orm'

import { glAccounts } from './gl-accounts.js'
import { journalEntries } from './journal-entries.js'
import { ledgerTransactions } from './ledger-transactions.js'
import { merchants } from './merchants.js'
import { paymentHolds } from './payment-holds.js'

export const merchantsRelations = relations(merchants, ({ many }) => ({
  ledgerTransactions: many(ledgerTransactions),
  paymentHolds: many(paymentHolds),
}))

export const ledgerTransactionsRelations = relations(ledgerTransactions, ({ one, many }) => ({
  merchant: one(merchants, {
    fields: [ledgerTransactions.merchantId],
    references: [merchants.merchantId],
  }),
  journalEntries: many(journalEntries),
  paymentHold: one(paymentHolds, {
    fields: [ledgerTransactions.transactionId],
    references: [paymentHolds.transactionId],
  }),
}))

export const journalEntriesRelations = relations(journalEntries, ({ one }) => ({
  transaction: one(ledgerTransactions, {
    fields: [journalEntries.transactionId],
    references: [ledgerTransactions.transactionId],
  }),
  glAccount: one(glAccounts, {
    fields: [journalEntries.glAccountId],
    references: [glAccounts.glAccountId],
  }),
}))

export const glAccountsRelations = relations(glAccounts, ({ many }) => ({
  journalEntries: many(journalEntries),
}))

export const paymentHoldsRelations = relations(paymentHolds, ({ one }) => ({
  transaction: one(ledgerTransactions, {
    fields: [paymentHolds.transactionId],
    references: [ledgerTransactions.transactionId],
  }),
  merchant: one(merchants, {
    fields: [paymentHolds.merchantId],
    references: [merchants.merchantId],
  }),
}))
