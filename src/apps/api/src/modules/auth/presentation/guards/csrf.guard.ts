import { timingSafeEqual } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from '@/modules/auth/domain/auth.constants.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { IS_PUBLIC_KEY } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { CanActivate, ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (isPublic) {
      return true
    }

    const request = context.switchToHttp().getRequest<Request>()
    if (SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
      return true
    }

    const cookies = request.cookies as Readonly<Record<string, unknown>> | undefined
    const rawCookie = cookies?.[CSRF_COOKIE_NAME]
    const rawHeader = request.headers[CSRF_HEADER_NAME]

    if (
      typeof rawCookie !== 'string' ||
      typeof rawHeader !== 'string' ||
      rawCookie.length === 0 ||
      rawHeader.length === 0
    ) {
      throw new ProblemException(ErrorCode.ERR_CSRF_INVALID)
    }

    const cookieBuf = Buffer.from(rawCookie, 'utf8')
    const headerBuf = Buffer.from(rawHeader, 'utf8')
    if (cookieBuf.length !== headerBuf.length || !timingSafeEqual(cookieBuf, headerBuf)) {
      throw new ProblemException(ErrorCode.ERR_CSRF_INVALID)
    }

    return true
  }
}
