import { Injectable } from '@nestjs/common'
import { outboxEvents } from '@workspace/database/audit'

import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'

import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/** Version of the `{ audit, data }` payload envelope (ADR 0005 amendment). */
export const OUTBOX_PAYLOAD_SCHEMA_VERSION = 1

/**
 * Drizzle `OutboxWriterPort` (ADR 0003, ADR 0005). The only module code allowed to import
 * `@workspace/database/audit`. It never opens its own transaction: it writes on the caller's
 * handle, which `drizzleExecutorOf` rejects unless that transaction is still open.
 */
@Injectable()
export class DrizzleOutboxWriter implements OutboxWriterPort {
  async append(tx: TransactionContext, messages: readonly OutboxMessage[]): Promise<void> {
    const executor = drizzleExecutorOf(tx)
    if (messages.length === 0) {
      return
    }
    try {
      await executor.insert(outboxEvents).values(
        messages.map((message) => ({
          eventId: message.eventId,
          aggregateType: message.aggregateType,
          aggregateId: message.aggregateId,
          eventType: message.eventType,
          payload: {
            schemaVersion: OUTBOX_PAYLOAD_SCHEMA_VERSION,
            audit: message.audit,
            data: message.data,
          },
        })),
      )
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
