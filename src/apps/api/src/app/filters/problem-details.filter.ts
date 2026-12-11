import { Catch, HttpException, Injectable, Logger } from '@nestjs/common'
import { ClsService } from 'nestjs-cls'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { REQUEST_ID_HEADER, resolveRequestId } from '@/app/request-context/request-id.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ERROR_CATALOG, ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common'
import type { ProblemDetails, ValidationIssue } from '@workspace/contracts/common'
import type { Request, Response } from 'express'

const PROBLEM_TYPE_PREFIX = 'https://bank.sigma.local/problems/'

const HTTP_STATUS_FALLBACK_CODE: Readonly<Record<number, ErrorCodeValue>> = {
  401: ErrorCode.ERR_UNAUTHORIZED_ACCESS,
  403: ErrorCode.ERR_FORBIDDEN_RESOURCE,
  404: ErrorCode.ERR_NOT_FOUND,
  409: ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
  412: ErrorCode.ERR_PRECONDITION_FAILED,
  422: ErrorCode.ERR_VALIDATION_FAILED,
  423: ErrorCode.ERR_ACCOUNT_LOCKED,
  428: ErrorCode.ERR_PRECONDITION_REQUIRED,
  429: ErrorCode.ERR_RATE_LIMITED,
  504: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
}

@Injectable()
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  readonly #logger = new Logger(ProblemDetailsFilter.name)

  constructor(private readonly cls: ClsService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const request = http.getRequest<Request>()
    const response = http.getResponse<Response>()

    const requestId = this.#resolveRequestId(request)
    const instance = this.#resolveInstancePath(request)
    const { errorCode, detail, errors } = this.#classifyException(exception)
    const entry = ERROR_CATALOG[errorCode]

    const body: ProblemDetails = {
      type: `${PROBLEM_TYPE_PREFIX}${errorCode}`,
      title: entry.title,
      status: entry.status,
      detail,
      instance,
      errorCode,
      requestId,
      timestamp: new Date().toISOString(),
      ...(errorCode === ErrorCode.ERR_VALIDATION_FAILED && errors && errors.length > 0
        ? { errors: [...errors] }
        : {}),
    }

    const logLine = `${request.method} ${instance} ${entry.status} ${errorCode} requestId=${requestId}`
    if (entry.status >= 500) {
      this.#logger.error(logLine, exception instanceof Error ? exception.stack : undefined)
    } else {
      this.#logger.warn(logLine)
    }

    response.setHeader('X-Request-Id', requestId)
    response.setHeader('Content-Type', 'application/problem+json')
    response.setHeader('Cache-Control', 'no-store')
    response.status(entry.status).json(body)
  }

  #classifyException(exception: unknown): {
    errorCode: ErrorCodeValue
    detail: string
    errors?: readonly ValidationIssue[]
  } {
    if (exception instanceof DomainError) {
      return {
        errorCode: exception.code,
        detail: exception.detail,
      }
    }

    if (exception instanceof ProblemException) {
      return {
        errorCode: exception.errorCode,
        detail: exception.detail,
        errors: exception.validationErrors,
      }
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus()
      const mappedCode = HTTP_STATUS_FALLBACK_CODE[status] ?? ErrorCode.ERR_INTERNAL
      return {
        errorCode: mappedCode,
        detail: ERROR_CATALOG[mappedCode].defaultDetail,
      }
    }

    return {
      errorCode: ErrorCode.ERR_INTERNAL,
      detail: ERROR_CATALOG[ErrorCode.ERR_INTERNAL].defaultDetail,
    }
  }

  #resolveRequestId(request: Request): string {
    const clsId: unknown = this.cls.getId()
    if (typeof clsId === 'string' && clsId.length > 0) {
      return clsId
    }
    // Unreachable while RequestContextMiddleware is mounted first (issue #75).
    // Defensive only: same validation policy, never the raw client header.
    return resolveRequestId(request.headers[REQUEST_ID_HEADER]).requestId
  }

  #resolveInstancePath(request: Request): string {
    const raw = request.originalUrl || request.url || '/'
    const queryIndex = raw.indexOf('?')
    return queryIndex === -1 ? raw : raw.slice(0, queryIndex)
  }
}
