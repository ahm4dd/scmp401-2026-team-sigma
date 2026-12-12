import { Catch, HttpException, Injectable, Logger } from '@nestjs/common'
import { ClsService } from 'nestjs-cls'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { sanitizeErrorForLog } from '@/app/logger/logger.config.js'
import { REQUEST_ID_HEADER, resolveRequestId } from '@/app/request-context/request-id.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ERROR_CATALOG, ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common'
import type { ProblemDetails, ValidationIssue } from '@workspace/contracts/common'
import type { Request, Response } from 'express'

const PROBLEM_TYPE_PREFIX = 'https://bank.sigma.local/problems/'

/**
 * Fallback classification for NestJS/Express HttpExceptions and raw
 * body-parser/http-errors exceptions that bypass DomainError and
 * ProblemException (ADR 0002, RFC 9110, issues #85 / #107).
 *
 * - Guards MUST throw ProblemException explicitly (ERR_FORBIDDEN_ROLE,
 *   ERR_CSRF_INVALID, ERR_STEP_UP_MFA_REQUIRED); resource-ownership checks in
 *   use cases MUST throw DomainError(ERR_FORBIDDEN_RESOURCE). A bare Nest
 *   ForbiddenException falls back to ERR_FORBIDDEN_ROLE.
 * - Domain and protocol conflicts MUST throw DomainError(ERR_CONCURRENT_TX_CONFLICT
 *   | ERR_ACCOUNT_STATE_INVALID) or ProblemException(ERR_IDEMPOTENCY_PAYLOAD_MISMATCH).
 *   A bare Nest ConflictException maps to 409 ERR_CONFLICT (never falsely labeled
 *   ERR_CONCURRENT_TX_CONFLICT).
 * - RFC 9110 protocol/framing statuses (400, 405, 409, 413, 415) map 1:1 to their
 *   canonical protocol error codes with static safe messages so raw parser details
 *   are never echoed and HTTP statuses are never rewritten to 422.
 */
const HTTP_STATUS_FALLBACK: Readonly<Record<number, ErrorCodeValue>> = {
  400: ErrorCode.ERR_BAD_REQUEST,
  401: ErrorCode.ERR_UNAUTHORIZED_ACCESS,
  403: ErrorCode.ERR_FORBIDDEN_ROLE,
  404: ErrorCode.ERR_NOT_FOUND,
  405: ErrorCode.ERR_METHOD_NOT_ALLOWED,
  409: ErrorCode.ERR_CONFLICT,
  412: ErrorCode.ERR_PRECONDITION_FAILED,
  413: ErrorCode.ERR_PAYLOAD_TOO_LARGE,
  415: ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
  422: ErrorCode.ERR_VALIDATION_FAILED,
  423: ErrorCode.ERR_ACCOUNT_LOCKED,
  428: ErrorCode.ERR_PRECONDITION_REQUIRED,
  429: ErrorCode.ERR_RATE_LIMITED,
  504: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
}

const BODY_PARSER_TYPE_MAP: Readonly<Record<string, ErrorCodeValue>> = {
  'entity.parse.failed': ErrorCode.ERR_BAD_REQUEST,
  'entity.verify.failed': ErrorCode.ERR_BAD_REQUEST,
  'request.aborted': ErrorCode.ERR_BAD_REQUEST,
  'request.size.invalid': ErrorCode.ERR_BAD_REQUEST,
  'stream.encoding.set': ErrorCode.ERR_BAD_REQUEST,
  'parameters.too.many': ErrorCode.ERR_BAD_REQUEST,
  'entity.too.large': ErrorCode.ERR_PAYLOAD_TOO_LARGE,
  'encoding.unsupported': ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
  'charset.unsupported': ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
}

interface ClassificationResult {
  readonly errorCode: ErrorCodeValue
  readonly detail: string
  readonly errors?: readonly ValidationIssue[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

function parseAllowCandidate(candidate: unknown): string | undefined {
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    return trimmed.length > 0 && !/[\r\n]/u.test(trimmed) ? trimmed : undefined
  }
  if (Array.isArray(candidate)) {
    const parts = candidate
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && !/[\r\n]/u.test(item))
    return parts.length > 0 ? parts.join(', ') : undefined
  }
  return undefined
}

function extractAllowFromSource(source: unknown): string | undefined {
  if (!isRecord(source)) {
    return undefined
  }
  const direct = parseAllowCandidate(source['Allow']) ?? parseAllowCandidate(source['allow'])
  if (direct !== undefined) {
    return direct
  }
  const headers = source['headers']
  if (isRecord(headers)) {
    return parseAllowCandidate(headers['Allow']) ?? parseAllowCandidate(headers['allow'])
  }
  return undefined
}

function classifyHttpStatus(status: number): ClassificationResult {
  const mappedCode = HTTP_STATUS_FALLBACK[status]
  if (mappedCode !== undefined) {
    return {
      errorCode: mappedCode,
      detail: ERROR_CATALOG[mappedCode].defaultDetail,
    }
  }
  if (status >= 400 && status < 500) {
    return {
      errorCode: ErrorCode.ERR_BAD_REQUEST,
      detail: ERROR_CATALOG[ErrorCode.ERR_BAD_REQUEST].defaultDetail,
    }
  }
  return {
    errorCode: ErrorCode.ERR_INTERNAL,
    detail: ERROR_CATALOG[ErrorCode.ERR_INTERNAL].defaultDetail,
  }
}

function extractBodyParserTypeCode(candidate: unknown): ErrorCodeValue | undefined {
  if (!isRecord(candidate)) {
    return undefined
  }
  const parserType = candidate['type']
  if (typeof parserType === 'string' && parserType in BODY_PARSER_TYPE_MAP) {
    return BODY_PARSER_TYPE_MAP[parserType]
  }
  return undefined
}

function extractRawHttpStatus(exception: unknown): number | undefined {
  if (!isRecord(exception)) {
    return undefined
  }
  const rawStatus =
    typeof exception['status'] === 'number'
      ? exception['status']
      : typeof exception['statusCode'] === 'number'
        ? exception['statusCode']
        : undefined
  if (
    rawStatus === undefined ||
    !Number.isInteger(rawStatus) ||
    rawStatus < 400 ||
    rawStatus > 599
  ) {
    return undefined
  }
  return rawStatus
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
      this.#logger.error(
        {
          err: sanitizeErrorForLog(exception),
          errorCode,
          status: entry.status,
          requestId,
        },
        logLine,
      )
    } else {
      this.#logger.warn(logLine)
    }

    if (entry.status === 405) {
      const allowHeader = this.#resolveAllowHeader(exception, response)
      if (allowHeader !== undefined) {
        response.setHeader('Allow', allowHeader)
      }
    }

    if (entry.status === 423 || entry.status === 429) {
      const retryAfterSeconds = this.#resolveRetryAfterSeconds(exception)
      if (retryAfterSeconds !== undefined) {
        response.setHeader('Retry-After', String(retryAfterSeconds))
      }
    }

    response.setHeader('X-Request-Id', requestId)
    response.setHeader('Content-Type', 'application/problem+json')
    response.setHeader('Cache-Control', 'no-store')
    response.status(entry.status).json(body)
  }

  #classifyException(exception: unknown): ClassificationResult {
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
      const parserCode = extractBodyParserTypeCode(exception.cause)
      if (parserCode !== undefined) {
        return {
          errorCode: parserCode,
          detail: ERROR_CATALOG[parserCode].defaultDetail,
        }
      }
      return classifyHttpStatus(exception.getStatus())
    }

    const rawParserCode = extractBodyParserTypeCode(exception)
    if (rawParserCode !== undefined) {
      return {
        errorCode: rawParserCode,
        detail: ERROR_CATALOG[rawParserCode].defaultDetail,
      }
    }

    const rawStatus = extractRawHttpStatus(exception)
    if (rawStatus !== undefined && rawStatus < 500) {
      return classifyHttpStatus(rawStatus)
    }

    return {
      errorCode: ErrorCode.ERR_INTERNAL,
      detail: ERROR_CATALOG[ErrorCode.ERR_INTERNAL].defaultDetail,
    }
  }

  #resolveRetryAfterSeconds(exception: unknown): number | undefined {
    if (exception instanceof DomainError || exception instanceof ProblemException) {
      const value = exception.retryAfterSeconds
      if (value !== undefined && Number.isInteger(value) && value > 0) {
        return value
      }
    }
    return undefined
  }

  #resolveAllowHeader(exception: unknown, response: Response): string | undefined {
    const existing =
      typeof response.getHeader === 'function' ? response.getHeader('Allow') : undefined
    if (existing !== undefined) {
      return undefined
    }
    const direct = extractAllowFromSource(exception)
    if (direct !== undefined) {
      return direct
    }
    if (exception instanceof HttpException) {
      const fromResponse = extractAllowFromSource(exception.getResponse())
      if (fromResponse !== undefined) {
        return fromResponse
      }
      return extractAllowFromSource(exception.cause)
    }
    if (isRecord(exception)) {
      return extractAllowFromSource(exception['cause'])
    }
    return undefined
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
