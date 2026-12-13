import { createHash } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'

import type { Env } from '@/app/config/env.schema.js'
import type {
  IdempotencyLookupResult,
  IdempotencyScope,
  IdempotencyStoredResponse,
} from '@/shared-kernel/application/ports/idempotency-lookup.port.js'
import type { Redis } from 'ioredis'

const MAX_IDEMPOTENCY_TTL_SECONDS = 86_400

interface CachedIdempotencyPayload {
  readonly requestHash: string
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
  readonly expiresAtIso: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCachedPayload(raw: string, now: Date): IdempotencyLookupResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { found: false }
  }

  if (!isPlainRecord(parsed)) {
    return { found: false }
  }

  const requestHash = parsed['requestHash']
  const responseStatus = parsed['responseStatus']
  const responseBody = parsed['responseBody']
  const expiresAtIso = parsed['expiresAtIso']

  if (
    typeof requestHash !== 'string' ||
    typeof responseStatus !== 'number' ||
    !Number.isInteger(responseStatus) ||
    !isPlainRecord(responseBody) ||
    typeof expiresAtIso !== 'string'
  ) {
    return { found: false }
  }

  const expiresAt = new Date(expiresAtIso)
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) {
    return { found: false }
  }

  return {
    found: true,
    requestHash,
    responseStatus,
    responseBody,
    expiresAt,
  }
}

/**
 * Best-effort 24-hour Redis fast-replay cache for committed `@Idempotent()` responses (ADR 0004).
 * PostgreSQL `ledger_schema.idempotency_keys` remains the durable source of truth; any Redis error
 * degrades transparently to a cache miss.
 */
@Injectable()
export class RedisIdempotencyCacheAdapter {
  constructor(
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  buildCacheKey(scope: IdempotencyScope): string {
    const scopeDigest = createHash('sha256')
      .update(`${scope.userId}\n${scope.method}\n${scope.path}\n${scope.idempotencyKey}`, 'utf8')
      .digest('hex')

    const nodeEnv = this.configService.get('NODE_ENV', { infer: true })
    const e2ePrefix = (globalThis as { e2ePrefix?: unknown }).e2ePrefix
    if (nodeEnv === 'test' && typeof e2ePrefix === 'string' && e2ePrefix.length > 0) {
      return `sigma:idempotency:${e2ePrefix}:${scopeDigest}`
    }
    return `sigma:idempotency:${scopeDigest}`
  }

  async get(scope: IdempotencyScope, now: Date): Promise<IdempotencyLookupResult> {
    if (this.redis === null) {
      return { found: false }
    }

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      const raw = await this.redis.get(this.buildCacheKey(scope))
      if (raw === null) {
        return { found: false }
      }
      return parseCachedPayload(raw, now)
    } catch {
      return { found: false }
    }
  }

  async set(scope: IdempotencyScope, record: IdempotencyStoredResponse, now: Date): Promise<void> {
    if (this.redis === null) {
      return
    }

    const remainingSeconds = Math.floor((record.expiresAt.getTime() - now.getTime()) / 1000)
    const ttlSeconds = Math.min(MAX_IDEMPOTENCY_TTL_SECONDS, remainingSeconds)
    if (ttlSeconds < 1) {
      return
    }

    const payload: CachedIdempotencyPayload = {
      requestHash: record.requestHash,
      responseStatus: record.responseStatus,
      responseBody: record.responseBody,
      expiresAtIso: record.expiresAt.toISOString(),
    }

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      await this.redis.set(this.buildCacheKey(scope), JSON.stringify(payload), 'EX', ttlSeconds)
    } catch {
      // Best-effort fast cache only; Postgres holds the durable record (ADR 0004).
    }
  }
}
