import { Global, Module } from '@nestjs/common'

import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { DrizzleOutboxWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-outbox-writer.adapter.js'

/**
 * Outbox context, stage 2 (Rule 01): exports the transaction-bound OutboxWriter port to every
 * producer context. The polling worker and audit hash chain (ADR 0005) arrive with S3-23.
 */
@Global()
@Module({
  providers: [{ provide: OUTBOX_WRITER_PORT_TOKEN, useClass: DrizzleOutboxWriter }],
  exports: [OUTBOX_WRITER_PORT_TOKEN],
})
export class OutboxModule {}
