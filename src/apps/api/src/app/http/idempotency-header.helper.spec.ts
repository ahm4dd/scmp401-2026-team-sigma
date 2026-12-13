import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  extractIdempotencyContext,
  IDEMPOTENCY_CLS_KEY,
} from '@/app/http/idempotency-header.helper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'

const KEY_1 = '11111111-1111-4111-8111-111111111111'

describe('shared http idempotency-header.helper', () => {
  it('produces canonical SHA-256 hash invariant to key ordering', () => {
    const reqA = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'post',
      path: '/api/v1/accounts/acc-1/deposits',
    } as unknown as Request
    const reqB = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'POST',
      path: '/api/v1/accounts/acc-1/deposits',
    } as unknown as Request

    const ctxA = extractIdempotencyContext(reqA, 'user-1', { b: 2, a: 'x' })
    const ctxB = extractIdempotencyContext(reqB, 'user-1', { a: 'x', b: 2 })
    const ctxC = extractIdempotencyContext(reqB, 'user-1', { a: 'y', b: 2 })

    expect(ctxA.method).toBe('POST')
    expect(ctxA.requestHash).toMatch(/^[0-9a-f]{64}$/u)
    expect(ctxA.requestHash).toBe(ctxB.requestHash)
    expect(ctxA.requestHash).not.toBe(ctxC.requestHash)
  })

  it('defaults empty path and nullish body cleanly', () => {
    const req = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'POST',
      path: '',
    } as unknown as Request

    const ctx = extractIdempotencyContext(req, 'user-1', undefined)
    expect(ctx.path).toBe('/')
    expect(ctx.requestHash).toHaveLength(64)
  })

  it('reuses pre-computed CLS idempotency context when userId matches', () => {
    const req = {
      headers: {},
      method: 'POST',
      path: '/api/v1/transfers',
    } as unknown as Request
    const clsContext = {
      userId: 'user-1',
      idempotencyKey: KEY_1,
      method: 'POST',
      path: '/api/v1/transfers',
      requestHash: 'f'.repeat(64),
    }

    const cls = {
      get: (key: string) => (key === IDEMPOTENCY_CLS_KEY ? clsContext : undefined),
    }

    expect(extractIdempotencyContext(req, 'user-1', { a: 1 }, cls as never)).toEqual(clsContext)
    expect(() => extractIdempotencyContext(req, 'other-user', { a: 1 }, cls as never)).toThrowError(
      ProblemException,
    )
  })

  it.each([undefined, 'not-a-uuid', '11111111-1111-1111-8111-111111111111', ['arr']])(
    'rejects missing or non-UUIDv4 X-Idempotency-Key (%j)',
    (headerValue) => {
      const req = {
        headers: { 'x-idempotency-key': headerValue },
        method: 'POST',
        path: '/api/v1/accounts/acc-1/deposits',
      } as unknown as Request

      let caught: unknown
      try {
        extractIdempotencyContext(req, 'user-1', { amount: '10.0000' })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ProblemException)
      expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)
    },
  )
})
