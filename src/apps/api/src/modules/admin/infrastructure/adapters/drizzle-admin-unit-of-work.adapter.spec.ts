import { createMock } from '@golevelup/ts-vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { DrizzleAdminUnitOfWork } from '@/modules/admin/infrastructure/adapters/drizzle-admin-unit-of-work.adapter.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { ConfigService } from '@nestjs/config'
import type { SQL } from 'drizzle-orm'

describe('drizzle admin unit of work adapter', () => {
  it('fails closed with ERR_INTERNAL when db is null', async () => {
    const config = createMock<ConfigService>()
    const uow = new DrizzleAdminUnitOfWork(null, config)

    await expect(uow.run(async () => 'ok')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('executes work inside a READ COMMITTED transaction with lock_timeout', async () => {
    const execute = vi.fn(async (_statement: unknown) => undefined)
    const transaction = vi.fn(
      async (
        work: (executor: { execute: typeof execute }) => Promise<unknown>,
        _config?: { isolationLevel?: string },
      ) => work({ execute }),
    )
    const db = { transaction } as unknown as DrizzleExecutor
    const config = createMock<ConfigService>()
    config.getOrThrow.mockReturnValue(2000)

    const uow = new DrizzleAdminUnitOfWork(db, config)
    const result = await uow.run(async () => 'committed')

    expect(result).toBe('committed')
    expect(config.getOrThrow).toHaveBeenCalledWith('DB_LOCK_TIMEOUT_MS')
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'read committed',
    })
    expect(execute).toHaveBeenCalledTimes(1)
    const statement = execute.mock.calls[0]?.[0]
    const compiled = new PgDialect().sqlToQuery(statement as SQL)
    expect(compiled.sql).toContain("set_config('lock_timeout'")
    expect(compiled.params).toEqual(['2000ms'])
  })
})
