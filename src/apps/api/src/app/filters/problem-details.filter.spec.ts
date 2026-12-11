import { createMock } from '@golevelup/ts-vitest'
import { NotFoundException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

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

describe('problem details filter (ADR 0002, Rule 02)', () => {
  it('formats DomainError into RFC 9457 with problem+json and no-store headers', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_test_123' })
    const filter = new ProblemDetailsFilter(cls)
    const { host, getResult } = createHostMocks()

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

  it('maps Nest NotFoundException to 404 ERR_NOT_FOUND and unknown errors to 500 ERR_INTERNAL without leaking details', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_err_789' })
    const filter = new ProblemDetailsFilter(cls)

    const notFound = createHostMocks('/api/v1/missing')
    filter.catch(new NotFoundException('Cannot GET /api/v1/missing'), notFound.host)
    expect(notFound.getResult().statusCode).toBe(404)
    expect(notFound.getResult().body?.['errorCode']).toBe('ERR_NOT_FOUND')

    const unexpected = createHostMocks('/api/v1/transfers')
    filter.catch(
      new Error('SELECT * FROM auth_schema.users failed: secret_password'),
      unexpected.host,
    )
    const unexpectedResult = unexpected.getResult()
    expect(unexpectedResult.statusCode).toBe(500)
    expect(unexpectedResult.body?.['errorCode']).toBe('ERR_INTERNAL')
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('secret_password')
    expect(String(unexpectedResult.body?.['detail'])).not.toContain('SELECT')
  })

  it('never echoes an invalid client X-Request-Id when the CLS context is missing (issue #75)', () => {
    // Outside a CLS context getId() returns undefined at runtime despite its type.
    const cls = createMock<ClsService>({ getId: () => undefined as unknown as string })
    const filter = new ProblemDetailsFilter(cls)
    const oversized = 'x'.repeat(300)
    const { host, getResult } = createHostMocks('/api/v1/transfers', {
      'x-request-id': oversized,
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
