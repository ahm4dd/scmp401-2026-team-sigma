import { Inject, Injectable } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'

import { IDEMPOTENCY_STORE_PORT_TOKEN } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'

import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'

/**
 * Periodically purges expired idempotency keys from `ledger_schema.idempotency_keys` (ADR 0004).
 */
@Injectable()
export class IdempotencyCleanupService {
  constructor(
    @Inject(IDEMPOTENCY_STORE_PORT_TOKEN)
    private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handleScheduledCleanup(): Promise<number> {
    return this.purgeExpiredKeys()
  }

  async purgeExpiredKeys(): Promise<number> {
    return this.idempotencyStore.deleteExpiredRecords(this.clock.now())
  }
}
