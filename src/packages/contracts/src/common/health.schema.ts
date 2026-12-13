import { z } from 'zod'

export const dependencyHealthStatusSchema = z.enum(['up', 'down', 'unconfigured']).meta({
  description: 'Connectivity status of a backing infrastructure dependency.',
  examples: ['up'],
})

export const healthResponseSchema = z
  .object({
    status: z.enum(['ok', 'degraded']).meta({
      description: 'Aggregate operational health status of the API service.',
      examples: ['ok'],
    }),
    timestamp: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp of the health check.',
      examples: ['2026-12-10T18:30:00.000Z'],
    }),
    checks: z.object({
      database: dependencyHealthStatusSchema,
      redis: dependencyHealthStatusSchema,
    }),
  })
  .meta({
    description: 'Operational health check response payload.',
  })

export const readinessIndicatorSchema = z
  .object({
    status: z.enum(['up', 'down']).meta({
      description: 'Readiness probe status of an individual backing dependency.',
      examples: ['up'],
    }),
    reason: z
      .enum(['unconfigured', 'unreachable', 'unexpected_response'])
      .optional()
      .meta({
        description:
          'Sanitized machine-readable failure category when status is down (never leaks credentials or internal errors).',
        examples: ['unreachable'],
      }),
  })
  .meta({
    description: 'Individual @nestjs/terminus dependency indicator status.',
  })

export const readinessResponseSchema = z
  .object({
    status: z.enum(['ok', 'error', 'degraded', 'shutting_down']).meta({
      description: 'Aggregate @nestjs/terminus readiness check status.',
      examples: ['ok'],
    }),
    info: z
      .object({
        database: readinessIndicatorSchema.optional(),
        redis: readinessIndicatorSchema.optional(),
      })
      .optional()
      .meta({
        description: 'Map of backing dependencies currently reporting healthy (up) status.',
      }),
    error: z
      .object({
        database: readinessIndicatorSchema.optional(),
        redis: readinessIndicatorSchema.optional(),
      })
      .optional()
      .meta({
        description: 'Map of backing dependencies currently reporting unhealthy (down) status.',
      }),
    details: z
      .object({
        database: readinessIndicatorSchema,
        redis: readinessIndicatorSchema,
      })
      .meta({
        description: 'Complete readiness indicator results for PostgreSQL and Redis.',
      }),
  })
  .meta({
    description: 'Operational readiness probe response payload.',
  })

export type DependencyHealthStatus = z.infer<typeof dependencyHealthStatusSchema>
export type HealthResponse = z.infer<typeof healthResponseSchema>
export type ReadinessIndicator = z.infer<typeof readinessIndicatorSchema>
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>
