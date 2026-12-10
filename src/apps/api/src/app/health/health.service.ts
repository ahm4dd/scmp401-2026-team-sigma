import { Inject, Injectable } from '@nestjs/common'

import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'
import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'

import type { DependencyHealthStatus, HealthResponse } from '@workspace/contracts/common'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'

@Injectable()
export class HealthService {
  constructor(
    @Inject(DB_POOL_TOKEN)
    private readonly pool: Pool | null,
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
  ) {}

  async check(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([this.#checkDatabase(), this.#checkRedis()])
    const status = database === 'down' || redis === 'down' ? 'degraded' : 'ok'

    return {
      status,
      timestamp: new Date().toISOString(),
      checks: {
        database,
        redis,
      },
    }
  }

  async #checkDatabase(): Promise<DependencyHealthStatus> {
    if (!this.pool) {
      return 'unconfigured'
    }
    try {
      await this.pool.query('SELECT 1')
      return 'up'
    } catch {
      return 'down'
    }
  }

  async #checkRedis(): Promise<DependencyHealthStatus> {
    if (!this.redis) {
      return 'unconfigured'
    }
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      const pong = await this.redis.ping()
      return pong === 'PONG' ? 'up' : 'down'
    } catch {
      return 'down'
    }
  }
}
