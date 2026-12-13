import { z } from 'zod'

/**
 * SRS amount-rule codes a money input field may declare (SR-3.1, SR-3.2, SR-3.4, SR-3.5,
 * UC-05 1a). The codes themselves are owned by the frozen catalog
 * (docs/ui-ux/error_catalog.md, ADR 0002); this list only names the two a field can map to.
 */
export const INVALID_AMOUNT_ERROR_CODES = [
  'ERR_INVALID_AMOUNT',
  'ERR_INVALID_DEPOSIT_AMOUNT',
] as const

export type InvalidAmountErrorCode = (typeof INVALID_AMOUNT_ERROR_CODES)[number]

export interface InvalidAmountErrorMarker {
  readonly errorCode: InvalidAmountErrorCode
}

/**
 * Marks money input schemas with the SRS code the API returns when a submitted amount
 * string fails the ADR 0006 rule. It is a private registry, not the global `.meta()`
 * registry, so the marker never reaches the OpenAPI document. Zod registries inherit
 * entries through `.meta()`/`.clone()`, so a marked schema stays marked after `.meta()`.
 */
export const invalidAmountErrorRegistry = z.registry<InvalidAmountErrorMarker>()

function unwrapSchema(schema: z.ZodType): unknown {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    return schema.unwrap()
  }
  return undefined
}

function findMarker(schema: unknown): InvalidAmountErrorCode | undefined {
  let current = schema
  while (current instanceof z.ZodType) {
    const marker = invalidAmountErrorRegistry.get(current)
    if (marker) {
      return marker.errorCode
    }
    current = unwrapSchema(current)
  }
  return undefined
}

function findObjectShape(schema: unknown): Readonly<Record<string, unknown>> | undefined {
  let current = schema
  while (current instanceof z.ZodType) {
    if (current instanceof z.ZodObject) {
      return current.shape
    }
    current = unwrapSchema(current)
  }
  return undefined
}

/**
 * Returns the SRS amount code declared by the field at `path` of a request schema, or
 * `undefined` when that field is not a marked money input.
 */
export function resolveInvalidAmountErrorCode(
  schema: unknown,
  path: readonly PropertyKey[],
): InvalidAmountErrorCode | undefined {
  if (path.length === 0) {
    return undefined
  }

  let current = schema
  for (const segment of path) {
    const shape = findObjectShape(current)
    if (!shape || typeof segment !== 'string' || !Object.hasOwn(shape, segment)) {
      return undefined
    }
    current = shape[segment]
  }
  return findMarker(current)
}
