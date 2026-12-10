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

export type DependencyHealthStatus = z.infer<typeof dependencyHealthStatusSchema>
export type HealthResponse = z.infer<typeof healthResponseSchema>
