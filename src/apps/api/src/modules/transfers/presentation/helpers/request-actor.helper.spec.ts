import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  extractAuthenticatedActor,
  extractRequestId,
} from '@/modules/transfers/presentation/helpers/request-actor.helper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'

describe('transfers request-actor.helper', () => {
  it('extractAuthenticatedActor returns valid userId and role', () => {
    const req = {
      user: { userId: 'user-1', role: Role.ADMIN_AUDITOR },
    } as unknown as Request

    expect(extractAuthenticatedActor(req)).toEqual({
      userId: 'user-1',
      role: Role.ADMIN_AUDITOR,
    })
  })

  it.each([
    undefined,
    null,
    'bad',
    { userId: '', role: Role.CUSTOMER },
    { userId: 'u', role: 'X' },
  ])('extractAuthenticatedActor throws ERR_UNAUTHORIZED_ACCESS for %j', (user) => {
    const req = { user } as unknown as Request
    let caught: unknown
    try {
      extractAuthenticatedActor(req)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProblemException)
    expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
  })

  it('extractRequestId clamps x-request-id or generates fallback ID', () => {
    expect(
      extractRequestId({ headers: { 'x-request-id': 'r'.repeat(70) } } as unknown as Request),
    ).toBe('r'.repeat(64))
    expect(
      extractRequestId({ headers: { 'x-request-id': '  ' } } as unknown as Request).length,
    ).toBeGreaterThan(0)
    expect(extractRequestId({ headers: {} } as unknown as Request).length).toBeGreaterThan(0)
  })
})
