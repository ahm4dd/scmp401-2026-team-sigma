import { StandardSchemaValidationPipe } from '@nestjs/common'
import { resolveInvalidAmountErrorCode } from '@workspace/contracts/common'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { ArgumentMetadata } from '@nestjs/common'
import type { ValidationIssue } from '@workspace/contracts/common'

interface StandardSchemaPathSegment {
  readonly key: PropertyKey
}

interface StandardSchemaIssueLike {
  readonly message: string
  readonly path?: readonly (PropertyKey | StandardSchemaPathSegment)[]
}

function escapeJsonPointerSegment(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1')
}

function normalizeIssuePath(
  path?: readonly (PropertyKey | StandardSchemaPathSegment)[],
): PropertyKey[] {
  return (path ?? []).map((item) =>
    typeof item === 'object' && item !== null && 'key' in item ? item.key : item,
  )
}

export function formatJsonPointer(
  path?: readonly (PropertyKey | StandardSchemaPathSegment)[],
): string {
  const keys = normalizeIssuePath(path)
  if (keys.length === 0) {
    return '/'
  }

  return `/${keys.map((key) => escapeJsonPointerSegment(String(key))).join('/')}`
}

export function mapStandardSchemaIssues(
  issues: readonly StandardSchemaIssueLike[],
): ValidationIssue[] {
  return issues.map((issue) => ({
    pointer: formatJsonPointer(issue.path),
    detail: sanitizeValidationDetail(issue.message),
  }))
}

function sanitizeValidationDetail(message: string): string {
  // Never echo raw submitted values in validation error details (Rule 02, ADR 0009).
  const cleaned = message
    .replaceAll(/received\s+(?:"[^"]*"|'[^']*'|`[^`]*`|[^\s,;)]+)/giu, 'invalid value')
    .trim()
  return cleaned.length > 0 ? cleaned : 'Invalid field value.'
}

function valueAtPath(input: unknown, path: readonly PropertyKey[]): unknown {
  let current = input
  for (const segment of path) {
    if (
      typeof current !== 'object' ||
      current === null ||
      typeof segment === 'symbol' ||
      !Object.hasOwn(current, segment)
    ) {
      return undefined
    }
    current = (current as Readonly<Record<string, unknown>>)[segment]
  }
  return current
}

/**
 * The SRS amount code for one issue, or `undefined`: the issue must sit on a money field
 * that its contract schema marks (`depositAmountInputSchema`, `transactionAmountInputSchema`)
 * and the submitted value there must be a JSON string. A missing or non-string amount is a
 * shape error and stays `ERR_VALIDATION_FAILED`.
 */
function amountErrorCodeOf(
  issue: StandardSchemaIssueLike,
  schema: unknown,
  input: unknown,
): ErrorCodeValue | undefined {
  const path = normalizeIssuePath(issue.path)
  if (typeof valueAtPath(input, path) !== 'string') {
    return undefined
  }
  const code = resolveInvalidAmountErrorCode(schema, path)
  return code === undefined ? undefined : ErrorCode[code]
}

/**
 * Builds the 422 problem for a failed request schema (Rule 02, ADR 0009, issue #71).
 *
 * Precedence: when every issue is an amount issue with the same SRS code, the response is
 * that code (`ERR_INVALID_AMOUNT` or `ERR_INVALID_DEPOSIT_AMOUNT`) with the catalog detail
 * and no `errors[]`. If any other field (or the unknown-key check) also fails, the response
 * is `ERR_VALIDATION_FAILED` with every issue, the amount pointer included, in `errors[]`.
 */
export function createValidationProblem(
  issues: readonly StandardSchemaIssueLike[],
  schema?: unknown,
  input?: unknown,
): ProblemException {
  const amountCodes = new Set(issues.map((issue) => amountErrorCodeOf(issue, schema, input)))
  const [onlyCode] = amountCodes
  if (amountCodes.size === 1 && onlyCode !== undefined) {
    return new ProblemException(onlyCode)
  }
  return new ProblemException(
    ErrorCode.ERR_VALIDATION_FAILED,
    undefined,
    mapStandardSchemaIssues(issues),
  )
}

/**
 * The built-in pipe hands its `exceptionFactory` only the issues. Choosing the SRS amount
 * code also needs the route schema and the submitted value, so `transform` is overridden
 * with the same steps as the base class (schema check, prototype-key stripping, validate).
 */
export class ProblemDetailsValidationPipe extends StandardSchemaValidationPipe {
  override async transform<T = unknown>(value: T, metadata: ArgumentMetadata): Promise<T> {
    const { schema } = metadata
    if (!schema || !this.toValidate(metadata)) {
      return value
    }

    this.stripProtoKeys(value)
    const result = await this.validate<T>(value, schema, this.validateOptions)
    if (result.issues) {
      throw createValidationProblem(result.issues, schema, value)
    }
    return this.isTransformEnabled ? result.value : value
  }
}

export function createStandardSchemaValidationPipe(): StandardSchemaValidationPipe {
  return new ProblemDetailsValidationPipe({
    errorHttpStatusCode: 422,
    exceptionFactory: (issues: readonly StandardSchemaIssueLike[]) =>
      createValidationProblem(issues),
  })
}
