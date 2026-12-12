import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

const STRONG_VERSION_ETAG_PATTERN = /^"v([1-9]\d*)"$/u

/**
 * Formats a monotonic version number as a strong HTTP ETag (`"v<version>"`, RFC 9110 §13.1.1).
 */
export function formatStrongEtag(version: number): string {
  if (!Number.isInteger(version) || version < 1) {
    throw new RangeError('ETag version must be a positive integer.')
  }
  return `"v${version}"`
}

/**
 * Parses and validates a required strong `If-Match: "v<version>"` header for non-ledger
 * optimistic locking (Rule 02 §7, Rule 06).
 * - Missing or blank header -> 428 ERR_PRECONDITION_REQUIRED
 * - Weak (`W/`), wildcard (`*`), multi-value, or malformed -> 412 ERR_PRECONDITION_FAILED
 */
export function parseRequiredIfMatchVersion(headerValue: string | string[] | undefined): number {
  if (headerValue === undefined) {
    throw new ProblemException(ErrorCode.ERR_PRECONDITION_REQUIRED)
  }

  let candidate: string
  if (Array.isArray(headerValue)) {
    const nonEmpty = headerValue.map((item) => item.trim()).filter((item) => item.length > 0)
    if (nonEmpty.length === 0) {
      throw new ProblemException(ErrorCode.ERR_PRECONDITION_REQUIRED)
    }
    if (nonEmpty.length > 1) {
      throw new ProblemException(ErrorCode.ERR_PRECONDITION_FAILED)
    }
    candidate = nonEmpty[0] ?? ''
  } else {
    candidate = headerValue.trim()
    if (candidate.length === 0) {
      throw new ProblemException(ErrorCode.ERR_PRECONDITION_REQUIRED)
    }
  }

  const match = STRONG_VERSION_ETAG_PATTERN.exec(candidate)
  const digits = match?.[1]
  if (digits === undefined) {
    throw new ProblemException(ErrorCode.ERR_PRECONDITION_FAILED)
  }

  const parsed = Number.parseInt(digits, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ProblemException(ErrorCode.ERR_PRECONDITION_FAILED)
  }
  return parsed
}

/**
 * Asserts optimistic-locking version equality (`412 ERR_PRECONDITION_FAILED` on mismatch).
 */
export function assertStrongEtagMatches(expectedVersion: number, currentVersion: number): void {
  if (expectedVersion !== currentVersion) {
    throw new ProblemException(ErrorCode.ERR_PRECONDITION_FAILED)
  }
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag
}

/**
 * Evaluates an optional `If-None-Match` header against a strong ETag (`304 Not Modified`).
 * Uses weak comparison per RFC 9110 §13.1.2 (supporting `W/"v<version>"` from compression proxies).
 */
export function matchesIfNoneMatch(
  headerValue: string | string[] | undefined,
  strongEtag: string,
): boolean {
  if (headerValue === undefined) {
    return false
  }
  const normalizedTarget = stripWeakPrefix(strongEtag)
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue
  return raw
    .split(',')
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === '*' || stripWeakPrefix(candidate) === normalizedTarget)
}
