import { Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

import { LoggingOutboxNotificationAdapter } from '@/modules/outbox/infrastructure/adapters/logging-outbox-notification.adapter.js'

describe('logging outbox notification adapter (ADR 0005)', () => {
  it('logs sanitized operational fields without PII', async () => {
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const adapter = new LoggingOutboxNotificationAdapter()

    await adapter.dispatch({
      eventId: '11111111-1111-4111-8111-111111111111',
      eventType: 'account.frozen',
      recipientUserId: '22222222-2222-4222-8222-222222222222',
      reasonCode: 'FRAUD_SUSPECTED',
      requestId: 'req_001',
      occurredAt: '2026-12-12T10:00:00.000Z',
    })

    expect(spy).toHaveBeenCalledWith({
      eventId: '11111111-1111-4111-8111-111111111111',
      eventType: 'account.frozen',
      recipientUserId: '22222222-2222-4222-8222-222222222222',
      reasonCode: 'FRAUD_SUSPECTED',
      requestId: 'req_001',
      occurredAt: '2026-12-12T10:00:00.000Z',
      message: 'Outbox notification dispatched',
    })
    spy.mockRestore()
  })
})
