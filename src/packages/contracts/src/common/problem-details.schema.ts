import { z } from 'zod'

export const validationIssueSchema = z
  .object({
    pointer: z.string().meta({
      description: 'RFC 6901 JSON Pointer to the invalid request field.',
      examples: ['/amount'],
    }),
    detail: z.string().meta({
      description: 'Safe constraint message without echoing the submitted value.',
      examples: ['Amount must be a positive decimal string with at most 2 decimal places.'],
    }),
  })
  .meta({
    description: 'Field-level validation issue item for 422 ERR_VALIDATION_FAILED responses.',
  })

export const problemDetailsSchema = z
  .object({
    type: z.string().meta({
      description: 'Stable problem URI identifying the canonical error code.',
      examples: ['https://bank.sigma.local/problems/ERR_VALIDATION_FAILED'],
    }),
    title: z.string().meta({
      description: 'Standard HTTP reason phrase for the response status.',
      examples: ['Unprocessable Entity'],
    }),
    status: z
      .number()
      .int()
      .min(400)
      .max(599)
      .meta({
        description: 'HTTP status code mapped from the frozen error catalog.',
        examples: [422],
      }),
    detail: z.string().meta({
      description: 'Safe human-readable error description.',
      examples: ['Request validation failed.'],
    }),
    instance: z.string().meta({
      description: 'Request path where the problem occurred.',
      examples: ['/api/v1/transfers'],
    }),
    errorCode: z.string().meta({
      description: 'Canonical Team SIGMA error code from docs/ui-ux/error_catalog.md.',
      examples: ['ERR_VALIDATION_FAILED'],
    }),
    requestId: z.string().meta({
      description: 'Correlation identifier matching the X-Request-Id response header.',
      examples: ['req_01JFD0K4X7Z9Q2M8N5P3R6T1V0'],
    }),
    timestamp: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp when the problem response was created.',
      examples: ['2026-12-10T18:30:00.000Z'],
    }),
    errors: z.array(validationIssueSchema).optional().meta({
      description: 'Present only on 422 ERR_VALIDATION_FAILED responses.',
    }),
  })
  .meta({
    description: 'RFC 9457 Problem Details error payload.',
  })

export type ValidationIssue = z.infer<typeof validationIssueSchema>
export type ProblemDetails = z.infer<typeof problemDetailsSchema>
