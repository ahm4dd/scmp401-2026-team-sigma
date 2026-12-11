import { sql } from 'drizzle-orm'
import { boolean, check, index, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

import { authSchema } from './schema.js'
import { users } from './users.js'

export const mfaFactors = authSchema.table(
  'mfa_factors',
  {
    mfaFactorId: uuid('mfa_factor_id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'restrict' }),
    factorType: varchar('factor_type', { length: 16 }).notNull().default('TOTP'),
    mfaSecretEncrypted: text('mfa_secret_encrypted').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_mfa_factors_type', sql`${table.factorType} IN ('TOTP')`),
    index('idx_mfa_factors_user_active')
      .on(table.userId)
      .where(sql`${table.isActive} = true`),
  ],
)

export type MfaFactorRow = typeof mfaFactors.$inferSelect
export type NewMfaFactorRow = typeof mfaFactors.$inferInsert
