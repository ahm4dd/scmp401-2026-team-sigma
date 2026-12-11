import { sql } from 'drizzle-orm'
import { char, check, index, timestamp, uuid } from 'drizzle-orm/pg-core'

import { authSchema } from './schema.js'
import { users } from './users.js'

/**
 * Single-use 10-character MFA backup codes (SR-1.4, F13).
 *
 * `backup_code_hash` MUST be computed as `HMAC-SHA256(BACKUP_CODE_PEPPER, normalized_code)`
 * encoded as 64 lowercase hexadecimal characters (never unsalted SHA-256).
 */
export const mfaBackupCodes = authSchema.table(
  'mfa_backup_codes',
  {
    backupCodeId: uuid('backup_code_id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'restrict' }),
    backupCodeHash: char('backup_code_hash', { length: 64 }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_mfa_backup_codes_hash_hex', sql`${table.backupCodeHash} ~ '^[0-9a-f]{64}$'`),
    index('idx_mfa_backup_codes_user_unused')
      .on(table.userId)
      .where(sql`${table.usedAt} IS NULL`),
  ],
)

export type MfaBackupCodeRow = typeof mfaBackupCodes.$inferSelect
export type NewMfaBackupCodeRow = typeof mfaBackupCodes.$inferInsert
