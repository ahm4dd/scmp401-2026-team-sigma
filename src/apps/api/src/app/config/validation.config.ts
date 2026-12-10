import { StandardSchemaValidationPipe } from '@nestjs/common'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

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

export function formatJsonPointer(
  path?: readonly (PropertyKey | StandardSchemaPathSegment)[],
): string {
  if (!path || path.length === 0) {
    return '/'
  }

  const segments = path.map((item) => {
    const key = typeof item === 'object' && item !== null && 'key' in item ? item.key : item
    return escapeJsonPointerSegment(String(key))
  })

  return `/${segments.join('/')}`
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

export function createStandardSchemaValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    errorHttpStatusCode: 422,
    exceptionFactory: (issues: readonly StandardSchemaIssueLike[]) =>
      new ProblemException(
        ErrorCode.ERR_VALIDATION_FAILED,
        undefined,
        mapStandardSchemaIssues(issues),
      ),
  })
}
