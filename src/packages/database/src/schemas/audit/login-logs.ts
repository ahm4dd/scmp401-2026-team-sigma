import { desc } from 'drizzle-orm'
import { index, inet, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

import { auditOutcomeEnum, auditSchema } from './schema.js'

export const loginLogs = auditSchema.table(
  'login_logs',
  {
    loginLogId: uuid('login_log_id').primaryKey().defaultRandom(),
    // Logical cross-schema reference to auth_schema.users(user_id) (ADR 0003)
    userId: uuid('user_id'),
    emailAttempted: varchar('email_attempted', { length: 255 }).notNull(),
    outcome: auditOutcomeEnum('outcome').notNull(),
    failureReason: varchar('failure_reason', { length: 64 }),
    ipAddress: inet('ip_address').notNull(),
    userAgent: varchar('user_agent', { length: 255 }),
    requestId: varchar('request_id', { length: 64 }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_login_logs_user_occurred').on(table.userId, desc(table.occurredAt)),
    index('idx_login_logs_email_occurred').on(table.emailAttempted, desc(table.occurredAt)),
  ],
)

export type LoginLogRow = typeof loginLogs.$inferSelect
export type NewLoginLogRow = typeof loginLogs.$inferInsert
