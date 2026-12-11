import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  extractAuthenticatedActor,
  extractRequestId,
} from '@/modules/accounts/presentation/helpers/request-actor.helper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'

describe('accounts request-actor.helper', () => {
  it('extractAuthenticatedActor returns valid userId and role', () => {
    const req = {
      user: { userId: 'user-1', role: Role.CUSTOMER },
    } as unknown as Request

    expect(extractAuthenticatedActor(req)).toEqual({
      userId: 'user-1',
      role: Role.CUSTOMER,
    })
  })

  it.each([
    undefined,
    null,
    'string-user',
    { userId: '   ', role: Role.CUSTOMER },
    { userId: 'user-1', role: 'UNKNOWN_ROLE' },
    { userId: 123, role: Role.BANK_STAFF },
  ])(
    'extractAuthenticatedActor rejects invalid req.user (%j) with ERR_UNAUTHORIZED_ACCESS',
    (user) => {
      const req = { user } as unknown as Request
      let caught: unknown
      try {
        extractAuthenticatedActor(req)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ProblemException)
      expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    },
  )

  it('extractRequestId clamps x-request-id header to 64 chars or generates a request ID', () => {
    const longId = 'a'.repeat(80)
    const reqWithHeader = { headers: { 'x-request-id': longId } } as unknown as Request
    expect(extractRequestId(reqWithHeader)).toBe('a'.repeat(64))

    const reqBlank = { headers: { 'x-request-id': '   ' } } as unknown as Request
    expect(extractRequestId(reqBlank).length).toBeGreaterThan(0)

    const reqMissing = { headers: {} } as unknown as Request
    expect(extractRequestId(reqMissing).length).toBeGreaterThan(0)
  })
})
