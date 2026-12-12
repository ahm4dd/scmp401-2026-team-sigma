import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { extractAuthenticatedActor, extractRequestId } from '@/app/http/request-actor.helper.js'
import { REQUEST_ID_PATTERN } from '@/app/request-context/request-id.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'
import type { ClsService } from 'nestjs-cls'

describe('shared http request-actor.helper', () => {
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

  it('extractRequestId prefers canonical CLS ID over raw client headers and sanitizes invalid fallback headers', () => {
    const cls = { getId: () => 'req_from_cls_middleware' } as unknown as Pick<ClsService, 'getId'>
    const reqWithForgedHeader = {
      headers: { 'x-request-id': 'forged\r\nheader' },
    } as unknown as Request
    expect(extractRequestId(reqWithForgedHeader, cls)).toBe('req_from_cls_middleware')

    const emptyCls = { getId: () => undefined } as unknown as Pick<ClsService, 'getId'>
    const validClientId = { headers: { 'x-request-id': 'client_req-01:ok' } } as unknown as Request
    expect(extractRequestId(validClientId, emptyCls)).toBe('client_req-01:ok')

    const injectedHeader = {
      headers: { 'x-request-id': 'bad header!\r\ninjection' },
    } as unknown as Request
    const sanitized = extractRequestId(injectedHeader, emptyCls)
    expect(sanitized).not.toContain('bad')
    expect(sanitized).toMatch(REQUEST_ID_PATTERN)

    const missingHeader = { headers: {} } as unknown as Request
    expect(extractRequestId(missingHeader)).toMatch(REQUEST_ID_PATTERN)
  })
})
