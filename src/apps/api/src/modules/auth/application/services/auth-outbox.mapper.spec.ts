import { describe, expect, it } from 'vitest'

import {
  AUTH_OUTBOX_EVENT_TYPE,
  toAuthOutboxMessage,
  toStepUpIssuedOutboxMessage,
} from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

describe('auth outbox mapper (ADR 0005, DR-4)', () => {
  const occurredAt = new Date('2026-12-12T00:00:00.000Z')
  const eventId = 'e1111111-1111-4111-8111-111111111111'
  const userId = '11111111-1111-4111-8111-111111111111'

  it('builds ADR 0005 compliant outbox messages and respects column widths', () => {
    for (const eventType of Object.values(AUTH_OUTBOX_EVENT_TYPE)) {
      expect(eventType.length).toBeLessThanOrEqual(64)
    }

    const message = toAuthOutboxMessage({
      eventId,
      eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_FAILED,
      aggregateType: 'user',
      aggregateId: null,
      actorId: null,
      role: null,
      resourceType: 'user',
      resourceId: null,
      outcome: 'FAILURE',
      reasonCode: 'ERR_INVALID_CREDENTIALS',
      requestId: 'req_123',
      occurredAt,
    })

    expect(message).toEqual({
      eventId,
      eventType: 'auth.login_failed',
      aggregateType: 'user',
      aggregateId: eventId,
      audit: {
        actorId: null,
        role: null,
        accountId: null,
        action: 'auth.login_failed',
        resourceType: 'user',
        resourceId: null,
        amount: null,
        outcome: 'FAILURE',
        reasonCode: 'ERR_INVALID_CREDENTIALS',
        requestId: 'req_123',
        occurredAt: '2026-12-12T00:00:00.000Z',
      },
      data: {},
    })
  })

  it('builds step-up issued audit messages without secrets', () => {
    const expiresAt = new Date('2026-12-12T00:05:00.000Z')
    const message = toStepUpIssuedOutboxMessage({
      eventId,
      userId,
      role: Role.CUSTOMER,
      action: 'TRANSFER',
      expiresAt,
      requestId: 'req_456',
      occurredAt,
    })

    expect(message.eventType).toBe('auth.step_up_issued')
    expect(message.aggregateId).toBe(userId)
    expect(message.audit.reasonCode).toBe('TRANSFER')
    expect(message.data).toEqual({
      action: 'TRANSFER',
      expiresAt: '2026-12-12T00:05:00.000Z',
    })
  })
})
