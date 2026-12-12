import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { RolesGuard } from '@/modules/auth/presentation/guards/roles.guard.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { AuthenticatedRequest } from '@/modules/auth/presentation/auth-request.types.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import type { ClsService } from 'nestjs-cls'

const TX = Object.freeze({}) as TransactionContext

function createContext(authUser?: AuthenticatedRequest['authUser']): ExecutionContext {
  const request = { authUser } as unknown as AuthenticatedRequest
  return createMock<ExecutionContext>({
    getHandler: () => (() => undefined) as never,
    getClass: () => (() => undefined) as never,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  })
}

function makeGuard() {
  const reflector = createMock<Reflector>()
  const unitOfWork = createMock<AuthUnitOfWorkPort>()
  unitOfWork.run.mockImplementation(async (work) => work(TX))
  const outboxWriter = createMock<OutboxWriterPort>()
  outboxWriter.append.mockResolvedValue(undefined)
  const clock = createMock<ClockPort>()
  clock.now.mockReturnValue(new Date('2026-12-12T00:00:00.000Z'))
  const idGenerator = createMock<IdGeneratorPort>()
  idGenerator.nextId.mockReturnValue('evt-1')
  const cls = createMock<ClsService>()
  cls.getId.mockReturnValue('req_1')

  return {
    guard: new RolesGuard(reflector, unitOfWork, outboxWriter, clock, idGenerator, cls),
    reflector,
    outboxWriter,
  }
}

describe('roles guard (SR-4.1, Rule 02)', () => {
  const principal = {
    userId: 'u1',
    role: Role.CUSTOMER,
    jti: 'j1',
    sessionIssuedAt: '2026-12-12T00:00:00.000Z',
    sessionIdleExpiresAt: '2026-12-12T00:15:00.000Z',
    sessionAbsoluteExpiresAt: '2026-12-12T08:00:00.000Z',
  }

  it('allows @Public() routes and routes with matching or empty @Roles()', async () => {
    const { guard, reflector } = makeGuard()

    reflector.getAllAndOverride.mockReturnValueOnce(true)
    expect(await guard.canActivate(createContext())).toBe(true)

    reflector.getAllAndOverride.mockReturnValueOnce(false).mockReturnValueOnce(undefined)
    expect(await guard.canActivate(createContext(principal))).toBe(true)

    reflector.getAllAndOverride.mockReturnValueOnce(false).mockReturnValueOnce([Role.CUSTOMER])
    expect(await guard.canActivate(createContext(principal))).toBe(true)
  })

  it('writes forbidden_role outbox audit event and throws 403 ERR_FORBIDDEN_ROLE when disallowed', async () => {
    const { guard, reflector, outboxWriter } = makeGuard()

    reflector.getAllAndOverride.mockReturnValueOnce(false).mockReturnValueOnce([Role.BANK_STAFF])

    await expect(guard.canActivate(createContext(principal))).rejects.toThrowError(
      expect.objectContaining({ errorCode: ErrorCode.ERR_FORBIDDEN_ROLE }),
    )
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)

    reflector.getAllAndOverride.mockReturnValueOnce(false).mockReturnValueOnce([Role.BANK_STAFF])
    await expect(guard.canActivate(createContext(undefined))).rejects.toThrowError(ProblemException)
  })
})
