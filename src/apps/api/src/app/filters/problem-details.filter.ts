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

interface HttpStatusFallback {
  readonly errorCode: ErrorCodeValue
  readonly detail?: string
}

/**
 * Fallback classification for NestJS/Express HttpExceptions that bypass
 * DomainError and ProblemException (ADR 0002, issue #85 / F11).
 *
 * - Guards MUST throw ProblemException explicitly (ERR_FORBIDDEN_ROLE,
 *   ERR_CSRF_INVALID, ERR_STEP_UP_MFA_REQUIRED); resource-ownership checks in
 *   use cases MUST throw DomainError(ERR_FORBIDDEN_RESOURCE). A bare Nest
 *   ForbiddenException (for example a guard returning `false`) falls back to
 *   ERR_FORBIDDEN_ROLE.
 * - Domain and protocol conflicts MUST throw DomainError(ERR_CONCURRENT_TX_CONFLICT
 *   | ERR_ACCOUNT_STATE_INVALID) or ProblemException(ERR_IDEMPOTENCY_PAYLOAD_MISMATCH).
 *   A bare Nest ConflictException is never falsely labeled ERR_CONCURRENT_TX_CONFLICT;
 *   it falls back to 422 ERR_VALIDATION_FAILED with a safe generic message.
 * - Express body-parser and client framing errors (400, 405, 413, 415) map to
 *   422 ERR_VALIDATION_FAILED with static safe messages so raw parser details
 *   are never echoed and client errors never become 500 ERR_INTERNAL.
 */
const HTTP_STATUS_FALLBACK: Readonly<Record<number, HttpStatusFallback>> = {
  400: {
    errorCode: ErrorCode.ERR_VALIDATION_FAILED,
    detail: 'Malformed request syntax or unreadable request payload.',
  },
  401: { errorCode: ErrorCode.ERR_UNAUTHORIZED_ACCESS },
  403: { errorCode: ErrorCode.ERR_FORBIDDEN_ROLE },
  404: { errorCode: ErrorCode.ERR_NOT_FOUND },
  405: {
    errorCode: ErrorCode.ERR_VALIDATION_FAILED,
    detail: 'HTTP method is not allowed for this endpoint.',
  },
  409: {
    errorCode: ErrorCode.ERR_VALIDATION_FAILED,
    detail: 'Request conflicts with the current state of the resource.',
  },
  412: { errorCode: ErrorCode.ERR_PRECONDITION_FAILED },
  413: {
    errorCode: ErrorCode.ERR_VALIDATION_FAILED,
    detail: 'Request payload exceeds the maximum allowed size.',
  },
  415: {
    errorCode: ErrorCode.ERR_VALIDATION_FAILED,
    detail: 'Unsupported media type.',
  },
  422: { errorCode: ErrorCode.ERR_VALIDATION_FAILED },
  423: { errorCode: ErrorCode.ERR_ACCOUNT_LOCKED },
  428: { errorCode: ErrorCode.ERR_PRECONDITION_REQUIRED },
  429: { errorCode: ErrorCode.ERR_RATE_LIMITED },
  504: { errorCode: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT },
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
      const fallback = HTTP_STATUS_FALLBACK[status]
      if (fallback !== undefined) {
        return {
          errorCode: fallback.errorCode,
          detail: fallback.detail ?? ERROR_CATALOG[fallback.errorCode].defaultDetail,
        }
      }
      if (status >= 400 && status < 500) {
        return {
          errorCode: ErrorCode.ERR_VALIDATION_FAILED,
          detail: ERROR_CATALOG[ErrorCode.ERR_VALIDATION_FAILED].defaultDetail,
        }
      }
      return {
        errorCode: ErrorCode.ERR_INTERNAL,
        detail: ERROR_CATALOG[ErrorCode.ERR_INTERNAL].defaultDetail,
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
