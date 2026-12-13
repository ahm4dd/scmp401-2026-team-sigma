import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { RedisThrottlerStorage } from '@/app/throttler/redis-throttler.storage.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Redis } from 'ioredis'

describe('redis throttler storage', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('enforces sliding-window counts and window expiry in Redis Lua mode (including lazy connect)', async () => {
    const redisMock = {
      status: 'wait',
      connect: vi.fn(async () => {
        redisMock.status = 'ready'
      }),
      eval: vi.fn().mockResolvedValueOnce([1, 60, 0, 0]).mockResolvedValueOnce([6, 42, 1, 42]),
    }

    const storage = new RedisThrottlerStorage(redisMock as unknown as Redis)

    const allowed = await storage.increment('key-auth-1', 60_000, 5, 0, 'default')
    expect(redisMock.connect).toHaveBeenCalledTimes(1)
    expect(redisMock.eval).toHaveBeenCalledTimes(1)
    expect(redisMock.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('TIME')"),
      1,
      'key-auth-1',
      '60000',
      '5',
      expect.stringMatching(/^[0-9a-f]{12}$/u),
    )
    expect(allowed).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    })

    const blocked = await storage.increment('key-auth-1', 60_000, 5, 0, 'default')
    expect(redisMock.connect).toHaveBeenCalledTimes(1)
    expect(blocked).toEqual({
      totalHits: 6,
      timeToExpire: 42,
      isBlocked: true,
      timeToBlockExpire: 42,
    })
  })

  it('fails closed with ERR_INTERNAL when Redis throws or returns malformed Lua output', async () => {
    const failingRedis = {
      status: 'ready',
      connect: vi.fn(),
      eval: vi.fn().mockRejectedValueOnce(new Error('ECONNRESET')),
    } as unknown as Redis

    const storage = new RedisThrottlerStorage(failingRedis)
    await expect(storage.increment('key-1', 60_000, 5, 0, 'default')).rejects.toMatchObject({
      errorCode: ErrorCode.ERR_INTERNAL,
    })

    const badShapeRedis = {
      status: 'ready',
      connect: vi.fn(),
      eval: vi.fn().mockResolvedValueOnce(['not-an-array']),
    } as unknown as Redis

    const storage2 = new RedisThrottlerStorage(badShapeRedis)
    await expect(storage2.increment('key-1', 60_000, 5, 0, 'default')).rejects.toBeInstanceOf(
      ProblemException,
    )
  })

  it('runs a strict sliding-window fallback when REDIS_TOKEN is null and clears on shutdown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    const storage = new RedisThrottlerStorage(null)

    const first = await storage.increment('mem-key', 60_000, 2, 0, 'default')
    expect(first).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    })

    vi.advanceTimersByTime(30_000)
    const second = await storage.increment('mem-key', 60_000, 2, 0, 'default')
    expect(second).toEqual({
      totalHits: 2,
      timeToExpire: 30,
      isBlocked: false,
      timeToBlockExpire: 0,
    })

    const blocked = await storage.increment('mem-key', 60_000, 2, 0, 'default')
    expect(blocked).toEqual({
      totalHits: 3,
      timeToExpire: 30,
      isBlocked: true,
      timeToBlockExpire: 30,
    })

    // Advance past first hit (30s left), leaving only second hit inside window
    vi.advanceTimersByTime(30_001)
    const afterSlide = await storage.increment('mem-key', 60_000, 2, 0, 'default')
    expect(afterSlide.isBlocked).toBe(false)
    expect(afterSlide.totalHits).toBe(2)

    storage.onApplicationShutdown()
    const freshAfterReset = await storage.increment('mem-key', 60_000, 2, 0, 'default')
    expect(freshAfterReset.totalHits).toBe(1)
  })

  it('prunes expired keys from in-memory fallback on sweep cycles (M2)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    const storage = new RedisThrottlerStorage(null)
    for (let i = 0; i < 60; i += 1) {
      await storage.increment(`stale-${i}`, 1000, 5, 0, 'default')
    }
    expect(storage.memoryKeyCount).toBe(60)

    vi.advanceTimersByTime(1500)
    // Next 40 calls reach MEMORY_SWEEP_INTERVAL (100), purging the 60 stale entries
    for (let i = 0; i < 40; i += 1) {
      await storage.increment(`fresh-${i}`, 60_000, 5, 0, 'default')
    }
    expect(storage.memoryKeyCount).toBe(40)
  })

  it('rejects non-positive ttl or limit with RangeError', async () => {
    const storage = new RedisThrottlerStorage(null)
    await expect(storage.increment('k', 0, 5, 0, 'default')).rejects.toThrowError(RangeError)
    await expect(storage.increment('k', 60_000, 0, 0, 'default')).rejects.toThrowError(RangeError)
  })
})
