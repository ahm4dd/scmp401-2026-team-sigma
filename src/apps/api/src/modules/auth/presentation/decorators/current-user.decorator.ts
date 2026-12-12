import { createParamDecorator } from '@nestjs/common'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { AuthenticatedPrincipalContext } from '@/modules/auth/application/services/auth.service.js'
import type { AuthenticatedRequest } from '@/modules/auth/presentation/auth-request.types.js'
import type { ExecutionContext } from '@nestjs/common'

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedPrincipalContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    if (!request.authUser) {
      throw new ProblemException(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }
    return request.authUser
  },
)
