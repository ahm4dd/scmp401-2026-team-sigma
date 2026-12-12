import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { CsrfGuard } from '@/modules/auth/presentation/guards/csrf.guard.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import type { Request } from 'express'

function createContext(
  method: string,
  cookies: Record<string, unknown> = {},
  headers: Record<string, unknown> = {},
): ExecutionContext {
  const request = { method, cookies, headers } as unknown as Request
  return createMock<ExecutionContext>({
    getHandler: () => (() => undefined) as never,
    getClass: () => (() => undefined) as never,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  })
}

describe('csrf guard (Rule 02, OWASP ASVS)', () => {
  it('skips @Public() routes and safe HTTP methods', () => {
    const reflector = createMock<Reflector>()
    const guard = new CsrfGuard(reflector)

    reflector.getAllAndOverride.mockReturnValueOnce(true)
    expect(guard.canActivate(createContext('POST'))).toBe(true)

    reflector.getAllAndOverride.mockReturnValue(false)
    expect(guard.canActivate(createContext('GET'))).toBe(true)
    expect(guard.canActivate(createContext('HEAD'))).toBe(true)
    expect(guard.canActivate(createContext('OPTIONS'))).toBe(true)
  })

  it('validates matching double-submit CSRF cookie and header and rejects mismatches', () => {
    const reflector = createMock<Reflector>()
    reflector.getAllAndOverride.mockReturnValue(false)
    const guard = new CsrfGuard(reflector)

    expect(
      guard.canActivate(
        createContext('POST', { sigma_csrf: 'abc123' }, { 'x-csrf-token': 'abc123' }),
      ),
    ).toBe(true)

    expect(() => guard.canActivate(createContext('POST', {}, {}))).toThrowError(
      expect.objectContaining({ errorCode: ErrorCode.ERR_CSRF_INVALID }),
    )
    expect(() =>
      guard.canActivate(
        createContext('POST', { sigma_csrf: 'abc123' }, { 'x-csrf-token': 'xyz789' }),
      ),
    ).toThrowError(expect.objectContaining({ errorCode: ErrorCode.ERR_CSRF_INVALID }))
    expect(() =>
      guard.canActivate(
        createContext('DELETE', { sigma_csrf: 'abc123' }, { 'x-csrf-token': 'short' }),
      ),
    ).toThrowError(expect.objectContaining({ errorCode: ErrorCode.ERR_CSRF_INVALID }))
  })
})
