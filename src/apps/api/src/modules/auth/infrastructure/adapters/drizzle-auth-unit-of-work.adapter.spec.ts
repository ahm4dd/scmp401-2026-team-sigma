import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it, vi } from 'vitest'

import { DrizzleAuthUnitOfWork } from '@/modules/auth/infrastructure/adapters/drizzle-auth-unit-of-work.adapter.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { ConfigService } from '@nestjs/config'

describe('drizzle auth unit of work adapter', () => {
  it('fails closed with ERR_INTERNAL when db is null', async () => {
    const config = createMock<ConfigService>()
    const uow = new DrizzleAuthUnitOfWork(null, config)

    await expect(uow.run(async () => 'ok')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('executes work inside a READ COMMITTED transaction with lock_timeout', async () => {
    const execute = vi.fn(async () => undefined)
    const db = {
      transaction: vi.fn(
        async (work: (executor: { execute: typeof execute }) => Promise<unknown>) =>
          work({ execute }),
      ),
    } as unknown as DrizzleExecutor
    const config = createMock<ConfigService>()
    config.getOrThrow.mockReturnValue(2000)

    const uow = new DrizzleAuthUnitOfWork(db, config)
    const result = await uow.run(async () => 'committed')

    expect(result).toBe('committed')
    expect(config.getOrThrow).toHaveBeenCalledWith('DB_LOCK_TIMEOUT_MS')
    expect(execute).toHaveBeenCalledTimes(1)
  })
})
