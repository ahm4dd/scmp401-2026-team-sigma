import { randomBytes } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { OnApplicationShutdown } from '@nestjs/common'
import type { ThrottlerStorage } from '@nestjs/throttler'
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js'
import type { Redis } from 'ioredis'

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local windowStart = nowMs - ttlMs

redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
local currentCount = redis.call('ZCARD', key)

if currentCount >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestMs = nowMs
  if oldest[2] ~= nil then
    oldestMs = tonumber(oldest[2])
  end
  local remainingMs = (oldestMs + ttlMs) - nowMs
  local retrySec = math.max(1, math.ceil(remainingMs / 1000))
  return { currentCount + 1, retrySec, 1, retrySec }
end

redis.call('ZADD', key, nowMs, member)
redis.call('PEXPIRE', key, ttlMs)

local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldestMs = nowMs
if oldest[2] ~= nil then
  oldestMs = tonumber(oldest[2])
end
local remainingMs = (oldestMs + ttlMs) - nowMs
local resetSec = math.max(1, math.ceil(remainingMs / 1000))
return { currentCount + 1, resetSec, 0, 0 }
`

function toPositiveSeconds(remainingMs: number): number {
  return Math.max(1, Math.ceil(remainingMs / 1000))
}

/**
 * Atomic Redis Sorted-Set sliding-window ThrottlerStorage (SAS §4.3, Rule 02).
 * Falls back to an in-memory sliding window only when `REDIS_TOKEN` is null
 * (`SKIP_INFRA=true` / unit tests); runtime Redis errors fail closed (`500 ERR_INTERNAL`).
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  readonly #memoryHits = new Map<string, number[]>()

  constructor(
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    _blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!Number.isFinite(ttl) || ttl <= 0 || !Number.isFinite(limit) || limit <= 0) {
      throw new RangeError('Throttler ttl and limit must be positive finite numbers.')
    }

    const nowMs = Date.now()
    if (this.redis === null) {
      return this.#incrementInMemory(key, nowMs, ttl, limit)
    }

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      const member = `${nowMs}:${randomBytes(6).toString('hex')}`
      const raw: unknown = await this.redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        String(nowMs),
        String(ttl),
        String(limit),
        member,
      )
      return this.#parseLuaResult(raw)
    } catch (error) {
      if (error instanceof ProblemException) {
        throw error
      }
      throw new ProblemException(ErrorCode.ERR_INTERNAL)
    }
  }

  onApplicationShutdown(): void {
    this.#memoryHits.clear()
  }

  #parseLuaResult(raw: unknown): ThrottlerStorageRecord {
    if (!Array.isArray(raw) || raw.length !== 4) {
      throw new ProblemException(ErrorCode.ERR_INTERNAL)
    }
    const totalHits = Number(raw[0])
    const timeToExpire = Number(raw[1])
    const isBlocked = Number(raw[2]) === 1
    const timeToBlockExpire = Number(raw[3])
    if (
      !Number.isFinite(totalHits) ||
      !Number.isFinite(timeToExpire) ||
      !Number.isFinite(timeToBlockExpire)
    ) {
      throw new ProblemException(ErrorCode.ERR_INTERNAL)
    }
    return {
      totalHits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire,
    }
  }

  #incrementInMemory(
    key: string,
    nowMs: number,
    ttlMs: number,
    limit: number,
  ): ThrottlerStorageRecord {
    const windowStart = nowMs - ttlMs
    const existing = (this.#memoryHits.get(key) ?? []).filter((ts) => ts > windowStart)

    if (existing.length >= limit) {
      this.#memoryHits.set(key, existing)
      const oldestMs = existing[0] ?? nowMs
      const retrySeconds = toPositiveSeconds(oldestMs + ttlMs - nowMs)
      return {
        totalHits: existing.length + 1,
        timeToExpire: retrySeconds,
        isBlocked: true,
        timeToBlockExpire: retrySeconds,
      }
    }

    const updated = [...existing, nowMs]
    this.#memoryHits.set(key, updated)
    const oldestMs = updated[0] ?? nowMs
    return {
      totalHits: updated.length,
      timeToExpire: toPositiveSeconds(oldestMs + ttlMs - nowMs),
      isBlocked: false,
      timeToBlockExpire: 0,
    }
  }
}
