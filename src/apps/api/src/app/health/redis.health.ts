import { Inject, Injectable } from '@nestjs/common'
import { HealthIndicatorService } from '@nestjs/terminus'

import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'

import type { HealthIndicatorResult } from '@nestjs/terminus'
import type { Redis } from 'ioredis'

/**
 * Custom @nestjs/terminus readiness indicator for Redis (F12).
 * Fails closed (status: down) whenever the client is unconfigured or PING fails,
 * without leaking credentials or internal socket details.
 */
@Injectable()
export class RedisHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
  ) {}

  async isHealthy(key = 'redis'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key)
    if (!this.redis) {
      return indicator.down({ reason: 'unconfigured' })
    }

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      const pong = await this.redis.ping()
      if (pong !== 'PONG') {
        return indicator.down({ reason: 'unexpected_response' })
      }
      return indicator.up()
    } catch {
      return indicator.down({ reason: 'unreachable' })
    }
  }
}
