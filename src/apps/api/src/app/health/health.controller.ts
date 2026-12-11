import { Controller, Get, SerializeOptions, UseFilters } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { HealthCheck, HealthCheckService } from '@nestjs/terminus'
import { healthResponseSchema } from '@workspace/contracts/common'

import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import { HealthService } from './health.service.js'
import { PostgresHealthIndicator } from './postgres.health.js'
import { RedisHealthIndicator } from './redis.health.js'
import { TerminusHealthExceptionFilter } from './terminus-health-exception.filter.js'

import type { HealthCheckResult } from '@nestjs/terminus'
import type { HealthResponse } from '@workspace/contracts/common'

@ApiTags('Operational')
@Controller('health')
export class HealthController {
  constructor(
    private readonly healthService: HealthService,
    private readonly healthCheckService: HealthCheckService,
    private readonly postgresIndicator: PostgresHealthIndicator,
    private readonly redisIndicator: RedisHealthIndicator,
  ) {}

  @Public()
  @Get()
  @SerializeOptions({ schema: healthResponseSchema })
  @ApiOperation({ summary: 'Operational liveness health check for API, PostgreSQL, and Redis' })
  @ApiResponse({
    status: 200,
    description: 'Service health status',
    standardSchema: healthResponseSchema,
  })
  check(): Promise<HealthResponse> {
    return this.healthService.check()
  }

  @Public()
  @Get('ready')
  @HealthCheck()
  @UseFilters(TerminusHealthExceptionFilter)
  @ApiOperation({
    summary: 'Readiness probe verifying PostgreSQL (SELECT 1) and Redis (PING) connectivity',
  })
  ready(): Promise<HealthCheckResult> {
    return this.healthCheckService.check([
      () => this.postgresIndicator.isHealthy('database'),
      () => this.redisIndicator.isHealthy('redis'),
    ])
  }
}
