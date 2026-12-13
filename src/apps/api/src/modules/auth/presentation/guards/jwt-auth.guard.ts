import { Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { AuthService } from '@/modules/auth/application/services/auth.service.js'
import { SESSION_COOKIE_NAME } from '@/modules/auth/domain/auth.constants.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { IS_PUBLIC_KEY } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { AuthenticatedRequest } from '@/modules/auth/presentation/auth-request.types.js'
import type { CanActivate, ExecutionContext } from '@nestjs/common'

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (isPublic) {
      return true
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    const cookies = request.cookies as Readonly<Record<string, unknown>> | undefined
    const rawToken = cookies?.[SESSION_COOKIE_NAME]
    const cookieToken = typeof rawToken === 'string' ? rawToken : undefined

    try {
      const principal = await this.authService.validateActiveSession(cookieToken)
      request.authUser = principal
      request.user = principal
      return true
    } catch (error) {
      if (error instanceof DomainError && error.code === ErrorCode.ERR_INTERNAL) {
        throw error
      }
      if (error instanceof ProblemException) {
        throw error
      }
      throw new ProblemException(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    }
  }
}
