import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it, vi } from 'vitest'

import { RedisIdempotencyCacheAdapter } from '@/app/idempotency/redis-idempotency-cache.adapter.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ConfigService } from '@nestjs/config'
import type { Redis } from 'ioredis'

const SCOPE = {
  userId: 'user-1',
  method: 'POST',
  path: '/api/v1/transfers',
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
} as const

function makeConfig(nodeEnv: Env['NODE_ENV'] = 'production'): ConfigService<Env, true> {
  const config = createMock<ConfigService<Env, true>>()
  config.get.mockImplementation((key: keyof Env) => {
    if (key === 'NODE_ENV') {
      return nodeEnv as never
    }
    return undefined as never
  })
  return config
}

describe('redis idempotency cache adapter', () => {
  it('returns miss when Redis is null and writes nothing', async () => {
    const now = new Date('2026-12-12T00:00:00.000Z')
    const adapter = new RedisIdempotencyCacheAdapter(null, makeConfig())

    await expect(adapter.get(SCOPE, now)).resolves.toEqual({ found: false })
    await expect(
      adapter.set(
        SCOPE,
        {
          requestHash: 'a'.repeat(64),
          responseStatus: 201,
          responseBody: { ok: true },
          expiresAt: new Date(now.getTime() + 60_000),
        },
        now,
      ),
    ).resolves.toBeUndefined()
  })

  it('stores and retrieves committed responses with bounded TTL and rejects expired/corrupt entries', async () => {
    const now = new Date('2026-12-12T00:00:00.000Z')
    const store = new Map<string, string>()
    const redisMock = {
      status: 'wait',
      connect: vi.fn(async () => {
        redisMock.status = 'ready'
      }),
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value)
        return 'OK'
      }),
    }

    const adapter = new RedisIdempotencyCacheAdapter(redisMock as unknown as Redis, makeConfig())
    const expiresAt = new Date(now.getTime() + 100_000 * 1000)

    await adapter.set(
      SCOPE,
      {
        requestHash: 'a'.repeat(64),
        responseStatus: 201,
        responseBody: { transferId: 'tx-1' },
        expiresAt,
      },
      now,
    )

    expect(redisMock.connect).toHaveBeenCalledTimes(1)
    expect(redisMock.set).toHaveBeenCalledWith(
      adapter.buildCacheKey(SCOPE),
      expect.any(String),
      'EX',
      86_400,
    )

    await expect(adapter.get(SCOPE, now)).resolves.toEqual({
      found: true,
      requestHash: 'a'.repeat(64),
      responseStatus: 201,
      responseBody: { transferId: 'tx-1' },
      expiresAt,
    })

    // Expired view -> cache miss
    await expect(adapter.get(SCOPE, new Date(expiresAt.getTime() + 1000))).resolves.toEqual({
      found: false,
    })

    // Corrupt JSON / non-record -> cache miss
    store.set(adapter.buildCacheKey(SCOPE), '{not-json')
    await expect(adapter.get(SCOPE, now)).resolves.toEqual({ found: false })
    store.set(adapter.buildCacheKey(SCOPE), JSON.stringify({ requestHash: 123 }))
    await expect(adapter.get(SCOPE, now)).resolves.toEqual({ found: false })
  })

  it('degrades cleanly on Redis errors and namespaces test keys with e2ePrefix', async () => {
    const now = new Date('2026-12-12T00:00:00.000Z')
    const failingRedis = {
      status: 'ready',
      connect: vi.fn(),
      get: vi.fn().mockRejectedValue(new Error('READONLY')),
      set: vi.fn().mockRejectedValue(new Error('ECONNRESET')),
    }

    const prev = (globalThis as { e2ePrefix?: string }).e2ePrefix
    ;(globalThis as { e2ePrefix?: string }).e2ePrefix = 'e2e_idem_1'

    try {
      const adapter = new RedisIdempotencyCacheAdapter(
        failingRedis as unknown as Redis,
        makeConfig('test'),
      )
      expect(adapter.buildCacheKey(SCOPE)).toMatch(/^sigma:idempotency:e2e_idem_1:[0-9a-f]{64}$/u)

      await expect(adapter.get(SCOPE, now)).resolves.toEqual({ found: false })
      await expect(
        adapter.set(
          SCOPE,
          {
            requestHash: 'a'.repeat(64),
            responseStatus: 201,
            responseBody: { ok: true },
            expiresAt: new Date(now.getTime() + 60_000),
          },
          now,
        ),
      ).resolves.toBeUndefined()
    } finally {
      if (prev === undefined) {
        delete (globalThis as { e2ePrefix?: string }).e2ePrefix
      } else {
        ;(globalThis as { e2ePrefix?: string }).e2ePrefix = prev
      }
    }
  })
})
