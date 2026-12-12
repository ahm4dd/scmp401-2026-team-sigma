import { Inject, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ClsService } from 'nestjs-cls'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { AUTH_UNIT_OF_WORK_TOKEN } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import {
  AUTH_OUTBOX_EVENT_TYPE,
  toAuthOutboxMessage,
} from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { IS_PUBLIC_KEY } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'
import { ROLES_KEY } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

import type { AuthUnitOfWorkPort } from '@/modules/auth/application/ports/auth-unit-of-work.port.js'
import type { AuthenticatedRequest } from '@/modules/auth/presentation/auth-request.types.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { CanActivate, ExecutionContext } from '@nestjs/common'

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AuthUnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
    private readonly cls: ClsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (isPublic) {
      return true
    }

    const requiredRoles = this.reflector.getAllAndOverride<readonly RoleValue[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (!requiredRoles || requiredRoles.length === 0) {
      return true
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    const principal = request.authUser
    if (!principal) {
      throw new ProblemException(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }

    if (requiredRoles.includes(principal.role)) {
      return true
    }

    const requestId = this.cls.getId() || 'req_unknown'
    try {
      await this.unitOfWork.run((tx) =>
        this.outboxWriter.append(tx, [
          toAuthOutboxMessage({
            eventId: this.idGenerator.nextId(),
            eventType: AUTH_OUTBOX_EVENT_TYPE.FORBIDDEN_ROLE,
            aggregateType: 'user',
            aggregateId: principal.userId,
            actorId: principal.userId,
            role: principal.role,
            resourceType: 'user',
            resourceId: principal.userId,
            outcome: 'FAILURE',
            reasonCode: ErrorCode.ERR_FORBIDDEN_ROLE,
            requestId,
            occurredAt: this.clock.now(),
            data: { requiredRoles: [...requiredRoles] },
          }),
        ]),
      )
    } catch {
      // Never mask 403 ERR_FORBIDDEN_ROLE if audit outbox append is temporarily unavailable.
    }

    throw new ProblemException(ErrorCode.ERR_FORBIDDEN_ROLE)
  }
}
