import { createMock } from '@golevelup/ts-vitest'
import { Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

import { IdempotencyCleanupService } from '@/modules/accounts/application/services/idempotency-cleanup.service.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { IdempotencyStorePort } from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'

describe('idempotency cleanup service (ADR 0004)', () => {
  it('purges expired idempotency records using ClockPort and logs positive counts', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z')
    const store = createMock<IdempotencyStorePort>()
    store.deleteExpiredRecords
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(0)
    const clock: ClockPort = { now: () => now }
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    const service = new IdempotencyCleanupService(store, clock)

    await expect(service.purgeExpiredKeys()).resolves.toBe(4)
    expect(store.deleteExpiredRecords).toHaveBeenCalledWith(now)

    await expect(service.handleScheduledCleanup()).resolves.toBe(4)
    expect(logSpy).toHaveBeenCalledWith('Purged 4 expired idempotency key(s)')

    await expect(service.handleScheduledCleanup()).resolves.toBe(0)
    expect(store.deleteExpiredRecords).toHaveBeenCalledTimes(3)
    logSpy.mockRestore()
  })

  it('catches and logs errors on scheduled cron ticks while propagating direct purgeExpiredKeys calls', async () => {
    const now = new Date('2026-12-12T06:00:00.000Z')
    const store = createMock<IdempotencyStorePort>()
    store.deleteExpiredRecords.mockRejectedValue(new DomainError(ErrorCode.ERR_TX_ROLLBACK))
    const clock: ClockPort = { now: () => now }
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const service = new IdempotencyCleanupService(store, clock)

    await expect(service.handleScheduledCleanup()).resolves.toBe(0)
    expect(errorSpy).toHaveBeenCalledWith('Scheduled idempotency cleanup failed: DomainError')

    await expect(service.purgeExpiredKeys()).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
    errorSpy.mockRestore()
  })
})
