import { sql } from 'drizzle-orm'
import {
  char,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

// oxlint-disable-next-line import/no-relative-parent-imports -- Drizzle Kit requires relative paths across schemas (Rule 03, ADR 0003)
import { users } from '../auth/users.js'
import { accountStatusEnum, accountTypeEnum, accountsSchema } from './schema.js'

export const accounts = accountsSchema.table(
  'accounts',
  {
    accountId: uuid('account_id').primaryKey().defaultRandom(),
    accountNumber: varchar('account_number', { length: 24 }).notNull(),
    // Physical FK to auth_schema.users(user_id) (F16); DB-level referential integrity
    // does not couple NestJS modules (code isolation is enforced by dependency-cruiser, ADR 0003).
    userId: uuid('user_id').notNull(),
    accountType: accountTypeEnum('account_type').notNull(),
    status: accountStatusEnum('status').notNull().default('ACTIVE'),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    balance: numeric('balance', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    overdraftLimit: numeric('overdraft_limit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    minBalanceFloor: numeric('min_balance_floor', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    interestRate: numeric('interest_rate', { precision: 6, scale: 4 }).notNull().default('0.0000'),
    freezeReasonCode: varchar('freeze_reason_code', { length: 64 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // The overdraft (SR-2.2) and Savings floor (SR-2.3) limits gate debits only, so
  // they are not static CHECKs: the trigger trg_accounts_debit_within_floor
  // (custom migration, ADR 0007) rejects a balance decrease that ends below the
  // floor, and lowering L_max on an overdrawn account still succeeds (SR-2.4).
  (table) => [
    unique('uq_accounts_account_number').on(table.accountNumber),
    foreignKey({
      name: 'fk_accounts_user_id',
      columns: [table.userId],
      foreignColumns: [users.userId],
    }).onDelete('restrict'),
    index('idx_accounts_user_id').on(table.userId),
    check('chk_accounts_overdraft_non_negative', sql`${table.overdraftLimit} >= 0`),
    check('chk_accounts_min_balance_floor_non_negative', sql`${table.minBalanceFloor} >= 0`),
    check('chk_accounts_interest_rate_non_negative', sql`${table.interestRate} >= 0`),
    check('chk_accounts_currency_usd', sql`${table.currency} = 'USD'`),
    check('chk_accounts_version_positive', sql`${table.version} >= 1`),
    check(
      'chk_accounts_savings_no_overdraft',
      sql`${table.accountType} <> 'SAVINGS' OR ${table.overdraftLimit} = 0`,
    ),
    check(
      'chk_accounts_savings_min_floor',
      sql`${table.accountType} <> 'SAVINGS' OR ${table.minBalanceFloor} >= 100.0000`,
    ),
  ],
)

export type AccountRow = typeof accounts.$inferSelect
export type NewAccountRow = typeof accounts.$inferInsert
