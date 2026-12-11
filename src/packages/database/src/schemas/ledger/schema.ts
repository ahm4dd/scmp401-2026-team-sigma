import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Ledger schema namespace (ADR 0003).
 */
export const ledgerSchema = pgSchema('ledger_schema')

export const transactionTypeEnum = ledgerSchema.enum('transaction_type_enum', [
  'DEPOSIT',
  'WITHDRAWAL',
  'TRANSFER',
  'PAYMENT',
  'INTEREST',
])

export const transactionStatusEnum = ledgerSchema.enum('transaction_status_enum', [
  'PENDING_SETTLEMENT',
  'COMPLETED',
  'FAILED',
  'REVERSED',
])

export const journalEntrySideEnum = ledgerSchema.enum('journal_entry_side_enum', [
  'DEBIT',
  'CREDIT',
])

/**
 * Class of an internal (general-ledger) account. Customer CURRENT/SAVINGS
 * accounts are bank liabilities and live in accounts_schema (ADR 0012).
 */
export const glAccountClassEnum = ledgerSchema.enum('gl_account_class_enum', [
  'ASSET',
  'LIABILITY',
  'INCOME',
  'EXPENSE',
])
