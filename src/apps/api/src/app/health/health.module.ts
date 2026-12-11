import { Module } from '@nestjs/common'
import { TerminusModule } from '@nestjs/terminus'

import { HealthController } from './health.controller.js'
import { HealthService } from './health.service.js'
import { PostgresHealthIndicator } from './postgres.health.js'
import { RedisHealthIndicator } from './redis.health.js'
import { TerminusHealthExceptionFilter } from './terminus-health-exception.filter.js'

@Module({
  imports: [TerminusModule.forRoot({ logger: false })],
  controllers: [HealthController],
  providers: [
    HealthService,
    PostgresHealthIndicator,
    RedisHealthIndicator,
    TerminusHealthExceptionFilter,
  ],
})
export class HealthModule {}
