import { relations } from 'drizzle-orm'

import { auditLogs } from './audit-logs.js'
import { outboxEvents } from './outbox-events.js'

export const outboxEventsRelations = relations(outboxEvents, ({ one }) => ({
  auditLog: one(auditLogs, {
    fields: [outboxEvents.eventId],
    references: [auditLogs.eventId],
  }),
}))

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  outboxEvent: one(outboxEvents, {
    fields: [auditLogs.eventId],
    references: [outboxEvents.eventId],
  }),
}))
