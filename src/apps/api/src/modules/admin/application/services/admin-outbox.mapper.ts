import type {
  OutboxJsonValue,
  OutboxMessage,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const ADMIN_OUTBOX_EVENT_TYPE = {
  REPORT_GENERATED: 'admin.report_generated',
  REPORT_EXPORTED: 'admin.report_exported',
} as const

const ADMIN_REPORT_RESOURCE = 'admin_report'
const AUDIT_REQUEST_ID_MAX_LENGTH = 64

export type AdminReportTypeValue = 'FINANCIAL_SUMMARY' | 'SECURITY_AUDIT' | 'RISK_EXPOSURE'

export interface AdminReportActor {
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

export interface AdminReportAuditInput {
  readonly eventId: string
  readonly reportType: AdminReportTypeValue
  readonly format: 'json' | 'csv' | 'pdf'
  /** Validated query filters only: never the cursor, never free text beyond the action filter. */
  readonly filters: Readonly<Record<string, OutboxJsonValue>>
  /** SHA-256 of the exported document; ignored for JSON views. */
  readonly contentSha256?: string
  readonly actor: AdminReportActor
  readonly occurredAt: Date
}

/**
 * Maps one successful report view (JSON) or export (CSV/PDF) to its audit outbox message
 * (DR-4, SR-4.2, UC-09, ADR 0005). A view has no persistent aggregate, so `aggregateId` is the
 * event id itself.
 */
export function toAdminReportOutboxMessage(input: AdminReportAuditInput): OutboxMessage {
  const eventType =
    input.format === 'json'
      ? ADMIN_OUTBOX_EVENT_TYPE.REPORT_GENERATED
      : ADMIN_OUTBOX_EVENT_TYPE.REPORT_EXPORTED

  return {
    eventId: input.eventId,
    eventType,
    aggregateType: ADMIN_REPORT_RESOURCE,
    aggregateId: input.eventId,
    audit: {
      actorId: input.actor.actorId,
      role: input.actor.actorRole,
      accountId: null,
      action: eventType,
      resourceType: ADMIN_REPORT_RESOURCE,
      resourceId: null,
      amount: null,
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: input.actor.requestId.slice(0, AUDIT_REQUEST_ID_MAX_LENGTH),
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      reportType: input.reportType,
      format: input.format,
      filters: input.filters,
      ...(input.format !== 'json' && input.contentSha256 !== undefined
        ? { contentSha256: input.contentSha256 }
        : {}),
    },
  }
}
