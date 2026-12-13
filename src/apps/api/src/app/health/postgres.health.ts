import { Inject, Injectable } from '@nestjs/common'
import { HealthIndicatorService } from '@nestjs/terminus'

import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'

import type { HealthIndicatorResult } from '@nestjs/terminus'
import type { Pool } from 'pg'

/**
 * Custom @nestjs/terminus readiness indicator for PostgreSQL (F12).
 * Fails closed (status: down) whenever the pool is unconfigured or SELECT 1 fails,
 * without leaking raw connection strings or SQL details.
 */
@Injectable()
export class PostgresHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    @Inject(DB_POOL_TOKEN)
    private readonly pool: Pool | null,
  ) {}

  async isHealthy(key = 'database'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key)
    if (!this.pool) {
      return indicator.down({ reason: 'unconfigured' })
    }

    try {
      await this.pool.query('SELECT 1')
      return indicator.up()
    } catch {
      return indicator.down({ reason: 'unreachable' })
    }
  }
}
