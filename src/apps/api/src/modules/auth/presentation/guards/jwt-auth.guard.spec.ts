import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { JwtAuthGuard } from '@/modules/auth/presentation/guards/jwt-auth.guard.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthService } from '@/modules/auth/application/services/auth.service.js'
import type { AuthenticatedRequest } from '@/modules/auth/presentation/auth-request.types.js'
import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'

function createExecutionContext(cookies: Record<string, unknown> = {}) {
  const request = { cookies } as unknown as AuthenticatedRequest
  const context = createMock<ExecutionContext>({
    getHandler: () => (() => undefined) as never,
    getClass: () => (() => undefined) as never,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  })
  return { context, request }
}

describe('jwt auth guard (Rule 02, SR-1.1)', () => {
  it('bypasses authentication on @Public() routes', async () => {
    const reflector = createMock<Reflector>()
    reflector.getAllAndOverride.mockReturnValue(true)
    const authService = createMock<AuthService>()
    const guard = new JwtAuthGuard(reflector, authService)
    const { context } = createExecutionContext()

    expect(await guard.canActivate(context)).toBe(true)
    expect(authService.validateActiveSession).not.toHaveBeenCalled()
  })

  it('attaches authUser when sigma_session is valid and throws ProblemException on invalid session', async () => {
    const reflector = createMock<Reflector>()
    reflector.getAllAndOverride.mockReturnValue(false)
    const authService = createMock<AuthService>()
    const principal = {
      userId: 'u1',
      role: Role.CUSTOMER,
      jti: 'j1',
      sessionIssuedAt: '2026-12-12T00:00:00.000Z',
      sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
      sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
    }
    authService.validateActiveSession.mockResolvedValueOnce(principal)

    const guard = new JwtAuthGuard(reflector, authService)
    const { context, request } = createExecutionContext({ sigma_session: 'jwt-token' })

    expect(await guard.canActivate(context)).toBe(true)
    expect(request.authUser).toEqual(principal)
    expect(request.user).toEqual(principal)

    authService.validateActiveSession.mockRejectedValueOnce(
      new DomainError(ErrorCode.ERR_UNAUTHORIZED_ACCESS),
    )
    await expect(guard.canActivate(createExecutionContext().context)).rejects.toThrowError(
      ProblemException,
    )

    authService.validateActiveSession.mockRejectedValueOnce(new DomainError(ErrorCode.ERR_INTERNAL))
    await expect(guard.canActivate(createExecutionContext().context)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
