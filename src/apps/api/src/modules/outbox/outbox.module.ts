import { Global, Module } from '@nestjs/common'

import { LOGIN_LOG_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/login-log-writer.port.js'
import {
  OUTBOX_NOTIFICATION_PORT_TOKEN,
  OUTBOX_WORKER_REPOSITORY_PORT_TOKEN,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { OutboxWorkerService } from '@/modules/outbox/application/services/outbox-worker.service.js'
import { DrizzleLoginLogWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-login-log-writer.adapter.js'
import { DrizzleOutboxWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-outbox-writer.adapter.js'
import { LoggingOutboxNotificationAdapter } from '@/modules/outbox/infrastructure/adapters/logging-outbox-notification.adapter.js'
import { DrizzleOutboxWorkerRepository } from '@/modules/outbox/infrastructure/repositories/drizzle-outbox-worker.repository.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'

/**
 * Outbox & Tamper-Evident Audit context (ADR 0003, ADR 0005, DR-4).
 * Exports the transaction-bound writers (`OutboxWriterPort`, `LoginLogWriterPort`),
 * the polling `OutboxWorkerService`, and its notification/repository ports.
 */
@Global()
@Module({
  providers: [
    { provide: CLOCK_PORT_TOKEN, useValue: systemClock },
    { provide: OUTBOX_WRITER_PORT_TOKEN, useClass: DrizzleOutboxWriter },
    { provide: LOGIN_LOG_WRITER_PORT_TOKEN, useClass: DrizzleLoginLogWriter },
    { provide: OUTBOX_WORKER_REPOSITORY_PORT_TOKEN, useClass: DrizzleOutboxWorkerRepository },
    { provide: OUTBOX_NOTIFICATION_PORT_TOKEN, useClass: LoggingOutboxNotificationAdapter },
    OutboxWorkerService,
  ],
  exports: [
    OUTBOX_WRITER_PORT_TOKEN,
    LOGIN_LOG_WRITER_PORT_TOKEN,
    OUTBOX_WORKER_REPOSITORY_PORT_TOKEN,
    OUTBOX_NOTIFICATION_PORT_TOKEN,
    OutboxWorkerService,
  ],
})
export class OutboxModule {}
