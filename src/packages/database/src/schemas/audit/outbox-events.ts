import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { auditSchema, outboxStatusEnum } from './schema.js'

export const outboxEvents = auditSchema.table(
  'outbox_events',
  {
    outboxId: uuid('outbox_id').primaryKey().defaultRandom(),
    seqNo: bigint('seq_no', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
    eventId: uuid('event_id').notNull(),
    aggregateType: varchar('aggregate_type', { length: 48 }).notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: outboxStatusEnum('status').notNull().default('PENDING'),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_outbox_events_seq_no').on(table.seqNo),
    unique('uq_outbox_events_event_id').on(table.eventId),
    check('chk_outbox_events_retry_count_non_negative', sql`${table.retryCount} >= 0`),
    index('idx_outbox_events_pending_poll')
      .on(table.seqNo)
      .where(sql`${table.status} = 'PENDING'`),
  ],
)

export type OutboxEventRow = typeof outboxEvents.$inferSelect
export type NewOutboxEventRow = typeof outboxEvents.$inferInsert
