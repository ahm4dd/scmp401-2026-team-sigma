import { Injectable, Logger } from '@nestjs/common'

import type {
  OutboxNotificationMessage,
  OutboxNotificationPort,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'

/**
 * Default PII-free security/governance notification dispatcher for the outbox worker (ADR 0005).
 * Logs only pseudonymous IDs, event metadata, and reason codes — never email, phone, or secrets.
 */
@Injectable()
export class LoggingOutboxNotificationAdapter implements OutboxNotificationPort {
  readonly #logger = new Logger(LoggingOutboxNotificationAdapter.name)

  async dispatch(message: OutboxNotificationMessage): Promise<void> {
    this.#logger.log({
      eventId: message.eventId,
      eventType: message.eventType,
      recipientUserId: message.recipientUserId,
      reasonCode: message.reasonCode,
      requestId: message.requestId,
      occurredAt: message.occurredAt,
      message: 'Outbox notification dispatched',
    })
  }
}
