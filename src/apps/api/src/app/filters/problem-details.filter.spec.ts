import { createMock } from '@golevelup/ts-vitest'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  InternalServerErrorException,
  Logger,
  MethodNotAllowedException,
  NotFoundException,
  PayloadTooLargeException,
  PreconditionFailedException,
  UnauthorizedException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mapStandardSchemaIssues } from '@/app/config/validation.config.js'
import { ProblemException } from '@/app/errors/problem-exception.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { ProblemDetailsFilter } from './problem-details.filter.js'

import type { ArgumentsHost } from '@nestjs/common'
import type { ClsService } from 'nestjs-cls'

function createHostMocks(
  url = '/api/v1/transfers?secret=hide',
  requestHeaders: Record<string, string> = {},
  initialResponseHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = { ...initialResponseHeaders }
  let statusCode = 0
  let jsonBody: Record<string, unknown> | undefined

  const response = {
    getHeader: vi.fn((key: string) => {
      const target = key.toLowerCase()
      const found = Object.entries(headers).find(([name]) => name.toLowerCase() === target)
      return found?.[1]
    }),
    setHeader: vi.fn((key: string, value: string) => {
      headers[key] = value
    }),
    status: vi.fn((code: number) => {
      statusCode = code
      return response
    }),
    json: vi.fn((body: Record<string, unknown>) => {
      jsonBody = body
      return response
    }),
  }

  const request = {
    method: 'POST',
    originalUrl: url,
    url,
    headers: requestHeaders,
  }

  const host = createMock<ArgumentsHost>({
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
      getNext: () => vi.fn(),
    }),
  })

  return {
    host,
    getResult: () => ({ statusCode, headers, body: jsonBody }),
  }
}

describe('problem details filter (ADR 0002, Rule 02, F11, H3, M6)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('formats DomainError into RFC 9457 with problem+json and no-store headers', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_test_123' })
    const filter = new ProblemDetailsFilter(cls)
    const { host, getResult } = createHostMocks()
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    filter.catch(new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS), host)

    const result = getResult()
    expect(result.statusCode).toBe(422)
    expect(result.headers['Content-Type']).toBe('application/problem+json')
    expect(result.headers['Cache-Control']).toBe('no-store')
    expect(result.headers['X-Request-Id']).toBe('req_test_123')
    expect(result.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_INSUFFICIENT_FUNDS',
      title: 'Unprocessable Entity',
      status: 422,
      instance: '/api/v1/transfers',
      errorCode: 'ERR_INSUFFICIENT_FUNDS',
      requestId: 'req_test_123',
    })
    expect(result.body?.['errors']).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledOnce()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('includes RFC 6901 errors[] for 422 ERR_VALIDATION_FAILED ProblemException', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_val_456' })
    const filter = new ProblemDetailsFilter(cls)
    const { host, getResult } = createHostMocks('/api/v1/transfers')

    const issues = mapStandardSchemaIssues([
      {
        path: [{ key: 'amount' }],
        message: 'Amount must be positive; received "-99.99"',
      },
    ])

    filter.catch(new ProblemException(ErrorCode.ERR_VALIDATION_FAILED, undefined, issues), host)

    const result = getResult()
    expect(result.statusCode).toBe(422)
    expect(result.body?.['errorCode']).toBe('ERR_VALIDATION_FAILED')
    expect(result.body?.['errors']).toEqual([
      {
        pointer: '/amount',
        detail: 'Amount must be positive; invalid value',
      },
    ])
  })

  it.each([
    [
      'BadRequestException (400 -> ERR_BAD_REQUEST)',
      new BadRequestException('Unexpected token "secret_val" in JSON at position 12'),
      400,
      ErrorCode.ERR_BAD_REQUEST,
      'secret_val',
    ],
    [
      'PayloadTooLargeException (413 -> ERR_PAYLOAD_TOO_LARGE)',
      new PayloadTooLargeException('request entity too large: raw_internal_limit'),
      413,
      ErrorCode.ERR_PAYLOAD_TOO_LARGE,
      'raw_internal_limit',
    ],
    [
      'UnsupportedMediaTypeException (415 -> ERR_UNSUPPORTED_MEDIA_TYPE)',
      new UnsupportedMediaTypeException('unsupported content-type: secret/type'),
      415,
      ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
      'secret/type',
    ],
    [
      'MethodNotAllowedException (405 -> ERR_METHOD_NOT_ALLOWED)',
      new MethodNotAllowedException('Method DELETE not allowed on internal_handler'),
      405,
      ErrorCode.ERR_METHOD_NOT_ALLOWED,
      'internal_handler',
    ],
    [
      'UnauthorizedException (401)',
      new UnauthorizedException('jwt expired: raw_token'),
      401,
      ErrorCode.ERR_UNAUTHORIZED_ACCESS,
      'raw_token',
    ],
    [
      'ForbiddenException (403 -> ERR_FORBIDDEN_ROLE)',
      new ForbiddenException('Forbidden resource: internal_guard'),
      403,
      ErrorCode.ERR_FORBIDDEN_ROLE,
      'internal_guard',
    ],
    [
      'NotFoundException (404)',
      new NotFoundException('Cannot GET /api/v1/missing'),
      404,
      ErrorCode.ERR_NOT_FOUND,
      'Cannot GET',
    ],
    [
      'ConflictException (409 -> ERR_CONFLICT, never falsely ERR_CONCURRENT_TX_CONFLICT)',
      new ConflictException('duplicate email: alice@bank.local'),
      409,
      ErrorCode.ERR_CONFLICT,
      'alice@bank.local',
    ],
    [
      'PreconditionFailedException (412)',
      new PreconditionFailedException('etag mismatch: v42'),
      412,
      ErrorCode.ERR_PRECONDITION_FAILED,
      'v42',
    ],
    [
      'UnprocessableEntityException (422)',
      new UnprocessableEntityException('raw_validation_leak'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
      'raw_validation_leak',
    ],
    [
      'HttpException 423 Locked',
      new HttpException('locked_secret', 423),
      423,
      ErrorCode.ERR_ACCOUNT_LOCKED,
      'locked_secret',
    ],
    [
      'HttpException 428 Precondition Required',
      new HttpException('precondition_secret', 428),
      428,
      ErrorCode.ERR_PRECONDITION_REQUIRED,
      'precondition_secret',
    ],
    [
      'HttpException 429 Rate Limited',
      new HttpException('ThrottlerException: Too Many Requests', 429),
      429,
      ErrorCode.ERR_RATE_LIMITED,
      'ThrottlerException',
    ],
    [
      'Unmapped 4xx HttpException (406 -> 400 ERR_BAD_REQUEST)',
      new HttpException('not acceptable: internal_mime', 406),
      400,
      ErrorCode.ERR_BAD_REQUEST,
      'internal_mime',
    ],
  ])(
    'maps %s to 4xx RFC 9457 at warn level without leaking raw details or stack traces',
    (_label, exception, expectedStatus, expectedCode, leakedToken) => {
      const cls = createMock<ClsService>({ getId: () => 'req_4xx_001' })
      const filter = new ProblemDetailsFilter(cls)
      const { host, getResult } = createHostMocks('/api/v1/transfers')
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      filter.catch(exception, host)

      const result = getResult()
      expect(result.statusCode).toBe(expectedStatus)
      expect(result.statusCode).toBeGreaterThanOrEqual(400)
      expect(result.statusCode).toBeLessThan(500)
      expect(result.headers['Content-Type']).toBe('application/problem+json')
      expect(result.headers['Cache-Control']).toBe('no-store')
      expect(result.body?.['errorCode']).toBe(expectedCode)
      expect(result.body?.['status']).toBe(expectedStatus)
      expect(result.body?.['type']).toBe(`https://bank.sigma.local/problems/${expectedCode}`)
      expect(result.body?.['errors']).toBeUndefined()
      expect(String(result.body?.['detail'])).not.toContain(leakedToken)
      expect(warnSpy).toHaveBeenCalledOnce()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(`${expectedStatus} ${expectedCode} requestId=req_4xx_001`),
      )
      expect(errorSpy).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      'raw body-parser entity.parse.failed',
      Object.assign(new SyntaxError('Unexpected token s in JSON: secret_raw_body'), {
        type: 'entity.parse.failed',
        status: 400,
        statusCode: 400,
        expose: true,
      }),
      400,
      ErrorCode.ERR_BAD_REQUEST,
      'secret_raw_body',
    ],
    [
      'raw body-parser entity.too.large',
      Object.assign(new Error('request entity too large: 15mb'), {
        type: 'entity.too.large',
        status: 413,
        statusCode: 413,
        expose: true,
      }),
      413,
      ErrorCode.ERR_PAYLOAD_TOO_LARGE,
      '15mb',
    ],
    [
      'raw body-parser encoding.unsupported',
      Object.assign(new Error('unsupported content encoding "secret-codec"'), {
        type: 'encoding.unsupported',
        status: 415,
        statusCode: 415,
        expose: true,
      }),
      415,
      ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
      'secret-codec',
    ],
    [
      'raw body-parser charset.unsupported',
      Object.assign(new Error('unsupported charset "UTF-7-internal"'), {
        type: 'charset.unsupported',
        status: 415,
        statusCode: 415,
        expose: true,
      }),
      415,
      ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
      'UTF-7-internal',
    ],
    [
      'raw http-errors 405 Method Not Allowed',
      Object.assign(new Error('Method not allowed: raw_route_leak'), {
        status: 405,
        statusCode: 405,
        expose: true,
        headers: { Allow: 'GET, POST' },
      }),
      405,
      ErrorCode.ERR_METHOD_NOT_ALLOWED,
      'raw_route_leak',
    ],
    [
      'raw http-errors 409 Conflict via statusCode fallback',
      Object.assign(new Error('Conflict on internal_key'), {
        statusCode: 409,
        expose: true,
      }),
      409,
      ErrorCode.ERR_CONFLICT,
      'internal_key',
    ],
  ])(
    'maps %s directly without falling into 500 ERR_INTERNAL (H3)',
    (_label, exception, expectedStatus, expectedCode, leakedToken) => {
      const cls = createMock<ClsService>({ getId: () => 'req_parser_001' })
      const filter = new ProblemDetailsFilter(cls)
      const { host, getResult } = createHostMocks('/api/v1/transfers')
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

      filter.catch(exception, host)

      const result = getResult()
      expect(result.statusCode).toBe(expectedStatus)
      expect(result.body?.['errorCode']).toBe(expectedCode)
      expect(result.body?.['status']).toBe(expectedStatus)
      expect(String(result.body?.['detail'])).not.toContain(leakedToken)
      expect(warnSpy).toHaveBeenCalledOnce()
      expect(errorSpy).not.toHaveBeenCalled()
    },
  )

  it('preserves Allow response header on 405 ERR_METHOD_NOT_ALLOWED from response or exception', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_405_001' })
    const filter = new ProblemDetailsFilter(cls)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    // 1. Existing Allow header on response is preserved
    const preSet = createHostMocks('/api/v1/transfers', {}, { Allow: 'GET, POST' })
    filter.catch(new MethodNotAllowedException(), preSet.host)
    expect(preSet.getResult().statusCode).toBe(405)
    expect(preSet.getResult().headers['Allow']).toBe('GET, POST')

    // 2. Allow header carried on HttpException response object
    const fromResponseObj = createHostMocks('/api/v1/transfers')
    filter.catch(
      new MethodNotAllowedException({ message: 'Not allowed', allow: ['GET', 'HEAD'] }),
      fromResponseObj.host,
    )
    expect(fromResponseObj.getResult().statusCode).toBe(405)
    expect(fromResponseObj.getResult().headers['Allow']).toBe('GET, HEAD')

    // 3. Allow header carried on http-errors cause wrapped by Nest ExpressAdapter
    const rawHttpErr = Object.assign(new Error('Method Not Allowed'), {
      status: 405,
      statusCode: 405,
      expose: true,
      headers: { allow: 'POST' },
    })
    const fromCause = createHostMocks('/api/v1/transfers')
    filter.catch(
      new HttpException('Method Not Allowed', 405, { cause: rawHttpErr }),
      fromCause.host,
    )
    expect(fromCause.getResult().statusCode).toBe(405)
    expect(fromCause.getResult().headers['Allow']).toBe('POST')
  })

  it('preserves explicit 403/409 DomainError and ProblemException codes', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_explicit_001' })
    const filter = new ProblemDetailsFilter(cls)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const resourceForbidden = createHostMocks('/api/v1/accounts/acc-2')
    filter.catch(new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE), resourceForbidden.host)
    expect(resourceForbidden.getResult().statusCode).toBe(403)
    expect(resourceForbidden.getResult().body?.['errorCode']).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)

    const roleForbidden = createHostMocks('/api/v1/admin/reports')
    filter.catch(new ProblemException(ErrorCode.ERR_FORBIDDEN_ROLE), roleForbidden.host)
    expect(roleForbidden.getResult().statusCode).toBe(403)
    expect(roleForbidden.getResult().body?.['errorCode']).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)

    const concurrentConflict = createHostMocks('/api/v1/transfers')
    filter.catch(new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT), concurrentConflict.host)
    expect(concurrentConflict.getResult().statusCode).toBe(409)
    expect(concurrentConflict.getResult().body?.['errorCode']).toBe(
      ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    )

    const idempotencyConflict = createHostMocks('/api/v1/transfers')
    filter.catch(
      new ProblemException(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH),
      idempotencyConflict.host,
    )
    expect(idempotencyConflict.getResult().statusCode).toBe(409)
    expect(idempotencyConflict.getResult().body?.['errorCode']).toBe(
      ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH,
    )

    expect(warnSpy).toHaveBeenCalledTimes(4)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('maps 5xx HttpExceptions and unknown errors at error level without leaking details or secrets in logs (M6)', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_err_789' })
    const filter = new ProblemDetailsFilter(cls)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const gatewayTimeout = createHostMocks('/api/v1/payments')
    filter.catch(
      new GatewayTimeoutException('upstream https://secret.internal'),
      gatewayTimeout.host,
    )
    expect(gatewayTimeout.getResult().statusCode).toBe(504)
    expect(gatewayTimeout.getResult().body?.['errorCode']).toBe(
      ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
    )
    expect(String(gatewayTimeout.getResult().body?.['detail'])).not.toContain('secret.internal')

    const serverError = createHostMocks('/api/v1/transfers')
    filter.catch(new InternalServerErrorException('pg_password=leaked'), serverError.host)
    expect(serverError.getResult().statusCode).toBe(500)
    expect(serverError.getResult().body?.['errorCode']).toBe(ErrorCode.ERR_INTERNAL)
    expect(String(serverError.getResult().body?.['detail'])).not.toContain('pg_password')

    const unexpected = createHostMocks('/api/v1/transfers')
    const sensitiveError = Object.assign(
      new Error(
        'SELECT * FROM auth_schema.users failed: postgres://sigma_app_login:db-pw-leak@pg:5432/sigma_bank Bearer jwt-secret-123 sigma_session=cookie-secret-456 email=alice@bank.local otp=123456',
      ),
      {
        token: 'extra-token-leak',
        keyBuffer: Buffer.from('raw-secret-buffer'),
      },
    )
    filter.catch(sensitiveError, unexpected.host)
    const unexpectedResult = unexpected.getResult()
    expect(unexpectedResult.statusCode).toBe(500)
    expect(unexpectedResult.body?.['errorCode']).toBe(ErrorCode.ERR_INTERNAL)
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('db-pw-leak')
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('SELECT')

    expect(errorSpy).toHaveBeenCalledTimes(3)
    expect(warnSpy).not.toHaveBeenCalled()

    // M6: Verify structured log payloads emitted to Logger.error contain no unredacted secrets/PII
    const allLoggedPayload = JSON.stringify(errorSpy.mock.calls)
    for (const secret of [
      'leaked',
      'db-pw-leak',
      'jwt-secret-123',
      'cookie-secret-456',
      'alice@bank.local',
      '123456',
      'extra-token-leak',
      'raw-secret-buffer',
    ]) {
      expect(allLoggedPayload).not.toContain(secret)
    }
    expect(allLoggedPayload).toContain('[REDACTED_BUFFER]')
  })

  it('never echoes an invalid client X-Request-Id when the CLS context is missing (issue #75)', () => {
    // Outside a CLS context getId() returns undefined at runtime despite its type.
    const cls = createMock<ClsService>({ getId: () => undefined as unknown as string })
    const filter = new ProblemDetailsFilter(cls)
    const { host, getResult } = createHostMocks('/api/v1/transfers', {
      'x-request-id': 'x'.repeat(300),
    })

    filter.catch(new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS), host)

    const result = getResult()
    const requestId = String(result.body?.['requestId'])
    expect(requestId).toMatch(/^req_[0-9a-f-]{36}$/u)
    expect(result.headers['X-Request-Id']).toBe(requestId)
  })

  it('keeps a valid client X-Request-Id when the CLS context is missing', () => {
    // Outside a CLS context getId() returns undefined at runtime despite its type.
    const cls = createMock<ClsService>({ getId: () => undefined as unknown as string })
    const filter = new ProblemDetailsFilter(cls)
    const { host, getResult } = createHostMocks('/api/v1/transfers', {
      'x-request-id': 'edge-trace-01',
    })

    filter.catch(new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS), host)

    expect(getResult().body?.['requestId']).toBe('edge-trace-01')
    expect(getResult().headers['X-Request-Id']).toBe('edge-trace-01')
  })

  it('emits Retry-After header on 423 ERR_ACCOUNT_LOCKED and 429 ERR_RATE_LIMITED only', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_retry_1' })
    const filter = new ProblemDetailsFilter(cls)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const locked = createHostMocks('/api/v1/auth/login')
    filter.catch(
      new DomainError(ErrorCode.ERR_ACCOUNT_LOCKED, undefined, { retryAfterSeconds: 900 }),
      locked.host,
    )
    expect(locked.getResult().statusCode).toBe(423)
    expect(locked.getResult().headers['Retry-After']).toBe('900')

    const rateLimited = createHostMocks('/api/v1/auth/login')
    filter.catch(
      new ProblemException(ErrorCode.ERR_RATE_LIMITED, undefined, undefined, {
        retryAfterSeconds: 60,
      }),
      rateLimited.host,
    )
    expect(rateLimited.getResult().statusCode).toBe(429)
    expect(rateLimited.getResult().headers['Retry-After']).toBe('60')

    const other = createHostMocks('/api/v1/auth/login')
    filter.catch(
      new DomainError(ErrorCode.ERR_INVALID_CREDENTIALS, undefined, { retryAfterSeconds: 60 }),
      other.host,
    )
    expect(other.getResult().statusCode).toBe(401)
    expect(other.getResult().headers['Retry-After']).toBeUndefined()
  })
})
