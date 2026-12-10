import { Controller, Get, SerializeOptions } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { healthResponseSchema } from '@workspace/contracts/common'

import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import { HealthService } from './health.service.js'

import type { HealthResponse } from '@workspace/contracts/common'

@ApiTags('Operational')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get()
  @SerializeOptions({ schema: healthResponseSchema })
  @ApiOperation({ summary: 'Operational health check for API, PostgreSQL, and Redis' })
  @ApiResponse({
    status: 200,
    description: 'Service health status',
    standardSchema: healthResponseSchema,
  })
  check(): Promise<HealthResponse> {
    return this.healthService.check()
  }
}
