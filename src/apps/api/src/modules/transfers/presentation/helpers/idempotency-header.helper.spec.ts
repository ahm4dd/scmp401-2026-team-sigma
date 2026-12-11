import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { extractTransferIdempotencyContext } from '@/modules/transfers/presentation/helpers/idempotency-header.helper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'

const KEY_1 = '22222222-2222-4222-8222-222222222222'

describe('transfers idempotency-header.helper', () => {
  it('computes canonical SHA-256 request hash and upper-cases HTTP method', () => {
    const req1 = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'post',
      path: '/api/v1/transfers',
    } as unknown as Request
    const req2 = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'POST',
      path: '/api/v1/transfers',
    } as unknown as Request

    const a = extractTransferIdempotencyContext(req1, 'user-1', { b: '2', a: '1' })
    const b = extractTransferIdempotencyContext(req2, 'user-1', { a: '1', b: '2' })
    expect(a.method).toBe('POST')
    expect(a.requestHash).toBe(b.requestHash)
  })

  it('defaults empty path and undefined body', () => {
    const req = {
      headers: { 'x-idempotency-key': KEY_1 },
      method: 'POST',
      path: '',
    } as unknown as Request

    const ctx = extractTransferIdempotencyContext(req, 'user-1', undefined)
    expect(ctx.path).toBe('/')
    expect(ctx.requestHash).toHaveLength(64)
  })

  it('throws ERR_IDEMPOTENCY_KEY_INVALID for invalid UUID header', () => {
    const req = {
      headers: { 'x-idempotency-key': 'invalid' },
      method: 'POST',
      path: '/api/v1/transfers',
    } as unknown as Request

    let caught: unknown
    try {
      extractTransferIdempotencyContext(req, 'user-1', {})
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProblemException)
    expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)
  })
})
