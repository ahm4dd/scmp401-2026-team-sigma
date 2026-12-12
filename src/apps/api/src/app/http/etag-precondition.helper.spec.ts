import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  assertStrongEtagMatches,
  formatStrongEtag,
  matchesIfNoneMatch,
  parseRequiredIfMatchVersion,
} from '@/app/http/etag-precondition.helper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

describe('etag precondition helper', () => {
  it('formats strong ETag headers for positive integer versions and rejects invalid versions', () => {
    expect(formatStrongEtag(1)).toBe('"v1"')
    expect(formatStrongEtag(42)).toBe('"v42"')
    expect(() => formatStrongEtag(0)).toThrowError(RangeError)
    expect(() => formatStrongEtag(-1)).toThrowError(RangeError)
    expect(() => formatStrongEtag(1.5)).toThrowError(RangeError)
  })

  it('rejects missing or blank If-Match headers with 428 ERR_PRECONDITION_REQUIRED', () => {
    for (const missing of [undefined, '', '   ', [], ['  ', '']]) {
      let caught: unknown
      try {
        parseRequiredIfMatchVersion(missing)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ProblemException)
      expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_PRECONDITION_REQUIRED)
      expect((caught as ProblemException).getStatus()).toBe(428)
    }
  })

  it('parses valid strong If-Match headers and rejects weak, wildcard, multi, or malformed values with 412', () => {
    expect(parseRequiredIfMatchVersion('"v1"')).toBe(1)
    expect(parseRequiredIfMatchVersion('  "v27"  ')).toBe(27)
    expect(parseRequiredIfMatchVersion(['"v4"'])).toBe(4)

    for (const invalid of [
      'W/"v1"',
      'w/"v1"',
      '*',
      '"v0"',
      '"v-1"',
      'v1',
      '"v1", "v2"',
      ['"v1"', '"v2"'],
      `"v${'9'.repeat(25)}"`,
    ]) {
      let caught: unknown
      try {
        parseRequiredIfMatchVersion(invalid)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ProblemException)
      expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)
      expect((caught as ProblemException).getStatus()).toBe(412)
    }
  })

  it('asserts strong ETag version equality', () => {
    expect(() => assertStrongEtagMatches(3, 3)).not.toThrow()
    let caught: unknown
    try {
      assertStrongEtagMatches(2, 3)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProblemException)
    expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)
    expect((caught as ProblemException).getStatus()).toBe(412)
  })

  it('evaluates If-None-Match headers using RFC 9110 weak comparison', () => {
    expect(matchesIfNoneMatch(undefined, '"v3"')).toBe(false)
    expect(matchesIfNoneMatch('"v2"', '"v3"')).toBe(false)
    expect(matchesIfNoneMatch('"v3"', '"v3"')).toBe(true)
    expect(matchesIfNoneMatch('W/"v3"', '"v3"')).toBe(true)
    expect(matchesIfNoneMatch('W/"v1", W/"v3"', '"v3"')).toBe(true)
    expect(matchesIfNoneMatch('w/"v3"', '"v3"')).toBe(false)
    expect(matchesIfNoneMatch(['"v1"', '"v3", "v4"'], '"v3"')).toBe(true)
    expect(matchesIfNoneMatch('*', '"v3"')).toBe(true)
  })
})
