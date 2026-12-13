import { desc } from 'drizzle-orm'
import { index, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

import { authSchema } from './schema.js'
import { users } from './users.js'

export const passwordHistory = authSchema.table(
  'password_history',
  {
    passwordHistoryId: uuid('password_history_id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'restrict' }),
    passwordHash: varchar('password_hash', { length: 72 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_password_history_user_created').on(table.userId, desc(table.createdAt))],
)

export type PasswordHistoryRow = typeof passwordHistory.$inferSelect
export type NewPasswordHistoryRow = typeof passwordHistory.$inferInsert
