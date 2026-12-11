import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it, vi } from 'vitest'

import { DrizzleRiskUnitOfWork } from '@/modules/risk/infrastructure/adapters/drizzle-risk-unit-of-work.adapter.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { ConfigService } from '@nestjs/config'

describe('drizzle risk unit of work adapter (ADR 0007)', () => {
  it('fails closed with ERR_INTERNAL when DB_TOKEN is null', async () => {
    const config = createMock<ConfigService>()
    const uow = new DrizzleRiskUnitOfWork(null, config)

    await expect(uow.run(async () => 'ok')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('runs work inside a Drizzle transaction using DB_LOCK_TIMEOUT_MS', async () => {
    const tx = { execute: vi.fn(async () => undefined) }
    const db = {
      transaction: vi.fn(async (callback: (executor: typeof tx) => Promise<unknown>) =>
        callback(tx),
      ),
    } as unknown as DrizzleExecutor
    const config = createMock<ConfigService>()
    config.getOrThrow.mockReturnValue(2500)

    const uow = new DrizzleRiskUnitOfWork(db, config)
    const result = await uow.run(async () => 'committed')

    expect(result).toBe('committed')
    expect(config.getOrThrow).toHaveBeenCalledWith('DB_LOCK_TIMEOUT_MS')
    expect(tx.execute).toHaveBeenCalledTimes(1)
  })
})
