import { describe, expect, it } from 'vitest'

import {
  REJECTED_CLIENT_REQUEST_ID_MAX_LENGTH,
  REQUEST_ID_MAX_LENGTH,
  generateRequestId,
  isAcceptableRequestId,
  resolveRequestId,
} from './request-id.js'

describe('request id resolution (Rule 02, issue #75)', () => {
  it('caps request ids at the audit_logs/login_logs request_id column width of 64', () => {
    expect(REQUEST_ID_MAX_LENGTH).toBe(64)
  })

  it('generates req_<uuid> ids that pass its own validation and fit varchar(64)', () => {
    const id = generateRequestId()

    expect(id).toMatch(/^req_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    expect(id.length).toBeLessThanOrEqual(REQUEST_ID_MAX_LENGTH)
    expect(isAcceptableRequestId(id)).toBe(true)
    expect(generateRequestId()).not.toBe(id)
  })

  it.each([
    ['a single character', 'a'],
    ['a client uuid', '7c9e6679-7425-40de-944b-e07fc1f90ae7'],
    ['a dotted/colon trace id', 'edge-01.trace:42_A'],
    ['exactly 64 characters', 'x'.repeat(64)],
  ])('accepts %s', (_label, value) => {
    expect(isAcceptableRequestId(value)).toBe(true)
    expect(resolveRequestId(value)).toStrictEqual({ requestId: value })
  })

  it.each([
    ['65 characters', 'x'.repeat(65)],
    ['300 characters', 'y'.repeat(300)],
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['leading and trailing whitespace', ' req_1 '],
    ['embedded whitespace', 'req abc'],
    ['a tab character', 'req\t1'],
    ['a newline (log forging)', 'req_1\nlevel=fatal'],
    ['a trailing newline', 'req_1\n'],
    ['CRLF (header/log injection)', 'req_1\r\nX-Injected: 1'],
    ['a NUL control character', 'req_1\0'],
    ['a header-joined duplicate', 'a, b'],
    ['non-ascii characters', 'req_é'],
    ['a slash', 'req/1'],
  ])('rejects %s and generates a fresh id', (_label, value) => {
    const resolved = resolveRequestId(value)

    expect(isAcceptableRequestId(value)).toBe(false)
    expect(resolved.requestId).not.toBe(value)
    expect(resolved.requestId).toMatch(/^req_/u)
    expect(isAcceptableRequestId(resolved.requestId)).toBe(true)
  })

  it('keeps a length-capped copy of a rejected client value for separate logging', () => {
    const oversized = 'z'.repeat(300)

    const resolved = resolveRequestId(oversized)

    expect(resolved.rejectedClientValue).toBe('z'.repeat(REJECTED_CLIENT_REQUEST_ID_MAX_LENGTH))
  })

  it('treats a repeated header (string[]) as invalid', () => {
    const resolved = resolveRequestId(['req_a', 'req_b'])

    expect(resolved.requestId).toMatch(/^req_/u)
    expect(resolved.requestId).not.toBe('req_a')
    expect(resolved.rejectedClientValue).toBe('req_a, req_b')
  })

  it('generates an id without a rejected value when the header is absent', () => {
    const resolved = resolveRequestId(undefined)

    expect(resolved.requestId).toMatch(/^req_/u)
    expect(resolved).not.toHaveProperty('rejectedClientValue')
  })

  it('rejects non-string values', () => {
    expect(isAcceptableRequestId(42)).toBe(false)
    expect(isAcceptableRequestId(undefined)).toBe(false)
  })
})
