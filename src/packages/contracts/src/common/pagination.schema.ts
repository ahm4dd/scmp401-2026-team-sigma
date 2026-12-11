import { z } from 'zod'

export const offsetPaginationQuerySchema = z
  .strictObject({
    page: z.coerce
      .number()
      .int()
      .min(1)
      .default(1)
      .meta({
        description: '1-based page number.',
        examples: [1],
      }),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .meta({
        description: 'Maximum items returned per page (1-100).',
        examples: [20],
      }),
  })
  .meta({
    description: 'Offset pagination query parameters.',
  })

export const cursorPaginationQuerySchema = z
  .strictObject({
    cursor: z
      .string()
      .min(1)
      .optional()
      .meta({
        description: 'Opaque base64url cursor returned by a previous page.',
        examples: ['eyJpZCI6IjU1MGU4NDAwIn0'],
      }),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .meta({
        description: 'Maximum items returned per page (1-100).',
        examples: [20],
      }),
  })
  .meta({
    description: 'Cursor pagination query parameters for append-only ledgers and audit logs.',
  })

export function createQueryBooleanSchema(defaultValue: boolean) {
  return z.preprocess((value: unknown) => {
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === 'true') return true
      if (normalized === 'false') return false
    }
    return value
  }, z.boolean().default(defaultValue))
}

export function createOffsetListResponseSchema<TItem extends z.ZodType>(itemSchema: TItem) {
  return z.object({
    object: z.literal('list'),
    data: z.array(itemSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    total: z.number().int().min(0),
    hasMore: z.boolean(),
  })
}

export function createCursorListResponseSchema<TItem extends z.ZodType>(itemSchema: TItem) {
  return z.object({
    object: z.literal('list'),
    data: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  })
}

export type OffsetPaginationQuery = z.infer<typeof offsetPaginationQuerySchema>
export type CursorPaginationQuery = z.infer<typeof cursorPaginationQuerySchema>
