import { Global, Module } from '@nestjs/common'

import { LOGIN_LOG_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/login-log-writer.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { DrizzleLoginLogWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-login-log-writer.adapter.js'
import { DrizzleOutboxWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-outbox-writer.adapter.js'

/**
 * Outbox context, stage 2 (Rule 01): exports the transaction-bound OutboxWriter and
 * LoginLogWriter ports to producer contexts. The polling worker and audit hash chain
 * (ADR 0005) arrive with S3-23.
 */
@Global()
@Module({
  providers: [
    { provide: OUTBOX_WRITER_PORT_TOKEN, useClass: DrizzleOutboxWriter },
    { provide: LOGIN_LOG_WRITER_PORT_TOKEN, useClass: DrizzleLoginLogWriter },
  ],
  exports: [OUTBOX_WRITER_PORT_TOKEN, LOGIN_LOG_WRITER_PORT_TOKEN],
})
export class OutboxModule {}
