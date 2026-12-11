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
) {
  const headers: Record<string, string> = {}
  let statusCode = 0
  let jsonBody: Record<string, unknown> | undefined

  const response = {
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

describe('problem details filter (ADR 0002, Rule 02, F11)', () => {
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
      'BadRequestException (malformed JSON)',
      new BadRequestException('Unexpected token "secret_val" in JSON at position 12'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
      'secret_val',
    ],
    [
      'PayloadTooLargeException (413)',
      new PayloadTooLargeException('request entity too large: raw_internal_limit'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
      'raw_internal_limit',
    ],
    [
      'UnsupportedMediaTypeException (415)',
      new UnsupportedMediaTypeException('unsupported content-type: secret/type'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
      'secret/type',
    ],
    [
      'MethodNotAllowedException (405)',
      new MethodNotAllowedException('Method DELETE not allowed on internal_handler'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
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
      'ConflictException (409 -> safe generic 422, never falsely ERR_CONCURRENT_TX_CONFLICT)',
      new ConflictException('duplicate email: alice@bank.local'),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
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
      'Unmapped 4xx HttpException (406)',
      new HttpException('not acceptable: internal_mime', 406),
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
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
      expect(String(result.body?.['detail'])).not.toContain(leakedToken)
      expect(warnSpy).toHaveBeenCalledOnce()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(`${expectedStatus} ${expectedCode} requestId=req_4xx_001`),
      )
      expect(errorSpy).not.toHaveBeenCalled()
    },
  )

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

  it('maps 5xx HttpExceptions and unknown errors at error level without leaking details', () => {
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
    filter.catch(
      new Error('SELECT * FROM auth_schema.users failed: secret_password'),
      unexpected.host,
    )
    const unexpectedResult = unexpected.getResult()
    expect(unexpectedResult.statusCode).toBe(500)
    expect(unexpectedResult.body?.['errorCode']).toBe(ErrorCode.ERR_INTERNAL)
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('secret_password')
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('SELECT')

    expect(errorSpy).toHaveBeenCalledTimes(3)
    expect(warnSpy).not.toHaveBeenCalled()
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
})
