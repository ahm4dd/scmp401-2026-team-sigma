import { sql } from 'drizzle-orm'
import {
  char,
  check,
  index,
  jsonb,
  smallint,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { ledgerSchema } from './schema.js'

export const idempotencyKeys = ledgerSchema.table(
  'idempotency_keys',
  {
    idempotencyRecordId: uuid('idempotency_record_id').primaryKey().defaultRandom(),
    // Logical cross-schema reference to auth_schema.users(user_id) (ADR 0003)
    userId: uuid('user_id').notNull(),
    method: varchar('method', { length: 10 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    responseStatus: smallint('response_status').notNull(),
    responseBody: jsonb('response_body').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('uq_idempotency_keys_scope').on(
      table.userId,
      table.method,
      table.path,
      table.idempotencyKey,
    ),
    check(
      'chk_idempotency_keys_expires_after_created',
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    check('chk_idempotency_keys_status_range', sql`${table.responseStatus} BETWEEN 100 AND 599`),
    check('chk_idempotency_keys_request_hash_hex', sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`),
    index('idx_idempotency_keys_expires_at').on(table.expiresAt),
  ],
)

export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect
export type NewIdempotencyKeyRow = typeof idempotencyKeys.$inferInsert
