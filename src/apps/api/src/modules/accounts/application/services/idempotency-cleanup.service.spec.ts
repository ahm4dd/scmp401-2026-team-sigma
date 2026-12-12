import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { IdempotencyCleanupService } from '@/modules/accounts/application/services/idempotency-cleanup.service.js'

import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'

describe('idempotency cleanup service (ADR 0004)', () => {
  it('purges expired idempotency records using ClockPort', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z')
    const store = createMock<IdempotencyStorePort>()
    store.deleteExpiredRecords.mockResolvedValue(4)
    const clock: ClockPort = { now: () => now }

    const service = new IdempotencyCleanupService(store, clock)

    await expect(service.purgeExpiredKeys()).resolves.toBe(4)
    expect(store.deleteExpiredRecords).toHaveBeenCalledWith(now)

    await expect(service.handleScheduledCleanup()).resolves.toBe(4)
    expect(store.deleteExpiredRecords).toHaveBeenCalledTimes(2)
  })
})
