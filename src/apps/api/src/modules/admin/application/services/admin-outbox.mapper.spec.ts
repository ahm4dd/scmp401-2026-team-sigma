import { describe, expect, it } from 'vitest'

import {
  ADMIN_OUTBOX_EVENT_TYPE,
  toAdminReportOutboxMessage,
} from '@/modules/admin/application/services/admin-outbox.mapper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { AdminReportAuditInput } from '@/modules/admin/application/services/admin-outbox.mapper.js'

const EVENT_ID = 'e1111111-1111-4111-8111-111111111111'
const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SHA = 'ab'.repeat(32)

function input(overrides: Partial<AdminReportAuditInput> = {}): AdminReportAuditInput {
  return {
    eventId: EVENT_ID,
    reportType: 'FINANCIAL_SUMMARY',
    format: 'json',
    filters: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
    actor: { actorId: ACTOR_ID, actorRole: Role.ADMIN_AUDITOR, requestId: 'req_report_01' },
    occurredAt: new Date('2026-12-12T12:00:00.000Z'),
    ...overrides,
  }
}

describe('admin report access to outbox message mapping (DR-4, SR-4.2, UC-09)', () => {
  it('exposes the two event types', () => {
    expect(ADMIN_OUTBOX_EVENT_TYPE).toEqual({
      REPORT_GENERATED: 'admin.report_generated',
      REPORT_EXPORTED: 'admin.report_exported',
    })
  })

  it('maps a JSON view to admin.report_generated without a checksum', () => {
    expect(toAdminReportOutboxMessage(input())).toEqual({
      eventId: EVENT_ID,
      eventType: 'admin.report_generated',
      aggregateType: 'admin_report',
      aggregateId: EVENT_ID,
      audit: {
        actorId: ACTOR_ID,
        role: Role.ADMIN_AUDITOR,
        accountId: null,
        action: 'admin.report_generated',
        resourceType: 'admin_report',
        resourceId: null,
        amount: null,
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: 'req_report_01',
        occurredAt: '2026-12-12T12:00:00.000Z',
      },
      data: {
        reportType: 'FINANCIAL_SUMMARY',
        format: 'json',
        filters: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
      },
    })
  })

  it.each(['csv', 'pdf'] as const)(
    'maps a %s download to admin.report_exported with the content checksum',
    (format) => {
      const message = toAdminReportOutboxMessage(
        input({ reportType: 'SECURITY_AUDIT', format, contentSha256: SHA }),
      )

      expect(message.eventType).toBe('admin.report_exported')
      expect(message.audit.action).toBe('admin.report_exported')
      expect(message.data).toEqual({
        reportType: 'SECURITY_AUDIT',
        format,
        filters: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
        contentSha256: SHA,
      })
    },
  )

  it('never adds contentSha256 to a JSON view', () => {
    const message = toAdminReportOutboxMessage(input({ contentSha256: SHA }))

    expect(message.data).not.toHaveProperty('contentSha256')
  })

  it('clamps the request id to the 64-character audit column width', () => {
    const message = toAdminReportOutboxMessage(
      input({
        actor: { actorId: ACTOR_ID, actorRole: Role.BANK_STAFF, requestId: 'r'.repeat(80) },
      }),
    )

    expect(message.audit.requestId).toBe('r'.repeat(64))
    expect(message.audit.role).toBe(Role.BANK_STAFF)
  })
})
