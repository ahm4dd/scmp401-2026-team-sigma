import { desc, sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  index,
  numeric,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { auditOutcomeEnum, auditSchema } from './schema.js'

export const auditLogs = auditSchema.table(
  'audit_logs',
  {
    auditId: uuid('audit_id').primaryKey().defaultRandom(),
    chainSeq: bigint('chain_seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
    // Unique idempotency key from outbox_events, intentionally WITHOUT a physical FK so
    // processed outbox rows can be pruned without blocking 7-year audit retention (ADR 0005, F14).
    eventId: uuid('event_id').notNull(),
    // Logical cross-schema references to auth_schema.users & accounts_schema.accounts (ADR 0003)
    actorId: uuid('actor_id'),
    accountId: uuid('account_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    role: varchar('role', { length: 32 }),
    action: varchar('action', { length: 64 }).notNull(),
    resourceType: varchar('resource_type', { length: 48 }),
    resourceId: uuid('resource_id'),
    amount: numeric('amount', { precision: 19, scale: 4 }),
    outcome: auditOutcomeEnum('outcome').notNull(),
    reasonCode: varchar('reason_code', { length: 64 }),
    requestId: varchar('request_id', { length: 64 }).notNull(),
    prevHash: char('prev_hash', { length: 64 }).notNull(),
    entryHash: char('entry_hash', { length: 64 }).notNull(),
  },
  (table) => [
    unique('uq_audit_logs_chain_seq').on(table.chainSeq),
    unique('uq_audit_logs_event_id').on(table.eventId),
    unique('uq_audit_logs_entry_hash').on(table.entryHash),
    check('chk_audit_logs_prev_hash_hex', sql`${table.prevHash} ~ '^[0-9a-f]{64}$'`),
    check('chk_audit_logs_entry_hash_hex', sql`${table.entryHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'chk_audit_logs_role_valid',
      sql`${table.role} IS NULL OR ${table.role} IN ('CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR')`,
    ),
    index('idx_audit_logs_occurred_desc').on(desc(table.occurredAt), desc(table.auditId)),
    index('idx_audit_logs_actor_occurred').on(table.actorId, desc(table.occurredAt)),
  ],
)

export type AuditLogRow = typeof auditLogs.$inferSelect
export type NewAuditLogRow = typeof auditLogs.$inferInsert
