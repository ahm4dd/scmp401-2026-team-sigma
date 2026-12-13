import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Audit schema namespace (ADR 0003).
 */
export const auditSchema = pgSchema('audit_schema')

export const auditOutcomeEnum = auditSchema.enum('audit_outcome_enum', ['SUCCESS', 'FAILURE'])

export const outboxStatusEnum = auditSchema.enum('outbox_status_enum', [
  'PENDING',
  'PROCESSED',
  'FAILED',
])
