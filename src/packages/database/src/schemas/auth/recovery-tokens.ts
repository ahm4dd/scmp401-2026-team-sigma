import { sql } from 'drizzle-orm'
import { char, check, index, integer, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

import { authSchema } from './schema.js'
import { users } from './users.js'

export const recoveryTokens = authSchema.table(
  'recovery_tokens',
  {
    recoveryTokenId: uuid('recovery_token_id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'restrict' }),
    resetTokenHash: char('reset_token_hash', { length: 64 }).notNull(),
    purpose: varchar('purpose', { length: 32 }).notNull(),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_recovery_tokens_hash').on(table.resetTokenHash),
    // Non-negative only (F26): enforcing > 3 attempts in application logic returns
    // 400 ERR_RECOVERY_TOKEN_INVALID instead of a 500 PostgreSQL CHECK violation.
    check('chk_recovery_tokens_failed_attempts_non_negative', sql`${table.failedAttempts} >= 0`),
    check(
      'chk_recovery_tokens_expires_after_created',
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    index('idx_recovery_tokens_user_expires').on(table.userId, table.expiresAt),
  ],
)

export type RecoveryTokenRow = typeof recoveryTokens.$inferSelect
export type NewRecoveryTokenRow = typeof recoveryTokens.$inferInsert
