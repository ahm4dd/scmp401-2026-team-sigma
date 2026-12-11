import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Accounts schema namespace (ADR 0003).
 */
export const accountsSchema = pgSchema('accounts_schema')

export const accountTypeEnum = accountsSchema.enum('account_type_enum', ['CURRENT', 'SAVINGS'])

export const accountStatusEnum = accountsSchema.enum('account_status_enum', [
  'ACTIVE',
  'FROZEN',
  'CLOSED',
])
