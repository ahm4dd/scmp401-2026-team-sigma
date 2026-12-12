import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import {
  apiClient,
  extractRetryAfterSeconds,
  normalizeApiBaseUrl,
  toApiProblem,
} from '@/lib/api-client.js'
import { server } from '@/testing/msw/server.js'

import type { components } from '@workspace/api-types'

const PASSWORD_RECOVERY_RESPONSE: components['schemas']['PasswordRecoveryRequestedResponse'] = {
  accepted: true,
  message: 'If an eligible account exists, a single-use recovery token has been dispatched.',
  tokenTtlMinutes: 15,
}

function clearTestCookies(): void {
  document.cookie = 'sigma_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  document.cookie = 'other=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
}

describe('apiClient CSRF middleware (M9)', () => {
  afterEach(() => {
    clearTestCookies()
  })

  it('echoes valid percent-encoded sigma_csrf cookie as X-CSRF-Token on unsafe POST requests', async () => {
    document.cookie = 'other=ignored; path=/'
    document.cookie = 'sigma_csrf=tok%2B1%3Da%3Db; path=/'

    let capturedCsrfHeader: string | null = null
    server.use(
      http.post('*/api/v1/auth/recover/password/request', ({ request }) => {
        capturedCsrfHeader = request.headers.get('X-CSRF-Token')
        return HttpResponse.json<components['schemas']['PasswordRecoveryRequestedResponse']>(
          PASSWORD_RECOVERY_RESPONSE,
          { status: 202 },
        )
      }),
    )

    const { data, response } = await apiClient.POST('/api/v1/auth/recover/password/request', {
      baseUrl: 'http://localhost:3000',
      body: { email: 'alice@sigma.local' },
    })

    expect(response.status).toBe(202)
    expect(data).toEqual(PASSWORD_RECOVERY_RESPONSE)
    expect(capturedCsrfHeader).toBe('tok+1=a=b')
  })

  it('handles malformed percent-encoded sigma_csrf cookie without throwing and omits X-CSRF-Token', async () => {
    document.cookie = 'sigma_csrf=bad%value; path=/'

    let capturedCsrfHeader: string | null = 'not-checked'
    server.use(
      http.post('*/api/v1/auth/recover/password/request', ({ request }) => {
        capturedCsrfHeader = request.headers.get('X-CSRF-Token')
        return HttpResponse.json<components['schemas']['PasswordRecoveryRequestedResponse']>(
          PASSWORD_RECOVERY_RESPONSE,
          { status: 202 },
        )
      }),
    )

    const { data, response } = await apiClient.POST('/api/v1/auth/recover/password/request', {
      baseUrl: 'http://localhost:3000',
      body: { email: 'alice@sigma.local' },
    })

    expect(response.status).toBe(202)
    expect(data).toEqual(PASSWORD_RECOVERY_RESPONSE)
    expect(capturedCsrfHeader).toBeNull()
  })

  it('omits X-CSRF-Token on safe GET requests even when sigma_csrf cookie is set', async () => {
    document.cookie = 'sigma_csrf=valid-token; path=/'

    let capturedCsrfHeader: string | null = 'not-checked'
    server.use(
      http.get('*/api/v1/auth/me', ({ request }) => {
        capturedCsrfHeader = request.headers.get('X-CSRF-Token')
        return HttpResponse.json<components['schemas']['CurrentUserResponse']>(
          {
            user: {
              userId: '11111111-1111-4111-8111-111111111111',
              email: 'alice@sigma.local',
              fullName: 'Alice Carter',
              phoneNumber: '+1-555-0199',
              role: 'CUSTOMER',
              authStatus: 'ACTIVE',
              mfaEnabled: true,
              kycVerified: true,
              lockedUntil: null,
              recoveryCooldownUntil: null,
              createdAt: '2026-12-01T10:00:00.000Z',
              updatedAt: '2026-12-10T18:00:00.000Z',
            },
            sessionIdleExpiresAt: '2026-12-10T18:45:00.000Z',
            sessionAbsoluteExpiresAt: '2026-12-11T02:30:00.000Z',
          },
          { status: 200 },
        )
      }),
    )

    const { data, response } = await apiClient.GET('/api/v1/auth/me', {
      baseUrl: 'http://localhost:3000',
    })

    expect(response.status).toBe(200)
    expect(data?.user.email).toBe('alice@sigma.local')
    expect(capturedCsrfHeader).toBeNull()
  })
})

describe('apiClient base URL normalization and problem parsing', () => {
  it('strips trailing /api/v1 prefixes and slashes to prevent double /api/v1 URLs', () => {
    expect(normalizeApiBaseUrl('/api/v1')).toBe('')
    expect(normalizeApiBaseUrl('/api/v1/')).toBe('')
    expect(normalizeApiBaseUrl('http://localhost:3000/api/v1')).toBe('http://localhost:3000')
    expect(normalizeApiBaseUrl('http://localhost:3000/api/v1/')).toBe('http://localhost:3000')
    expect(normalizeApiBaseUrl('https://api.sigma.local///')).toBe('https://api.sigma.local')
  })

  it('extracts Retry-After delta-seconds and HTTP-date headers into ApiProblem', () => {
    const deltaResponse = new Response(null, {
      status: 423,
      headers: { 'Retry-After': '900' },
    })
    expect(extractRetryAfterSeconds(deltaResponse)).toBe(900)

    const futureDate = new Date(Date.now() + 60_000).toUTCString()
    const dateResponse = new Response(null, {
      status: 429,
      headers: { 'Retry-After': futureDate },
    })
    const parsedFromDate = extractRetryAfterSeconds(dateResponse)
    expect(parsedFromDate).toBeGreaterThanOrEqual(55)
    expect(parsedFromDate).toBeLessThanOrEqual(65)

    const problemPayload: components['schemas']['ProblemDetails'] = {
      type: 'https://bank.sigma.local/problems/ERR_ACCOUNT_LOCKED',
      title: 'Locked',
      status: 423,
      detail: 'Account is temporarily locked for 15 minutes after repeated failed attempts.',
      instance: '/api/v1/auth/login',
      errorCode: 'ERR_ACCOUNT_LOCKED',
      requestId: 'req_lock_001',
      timestamp: '2026-12-10T18:30:00.000Z',
    }

    const problem = toApiProblem(problemPayload, deltaResponse)
    expect(problem.errorCode).toBe('ERR_ACCOUNT_LOCKED')
    expect(problem.requestId).toBe('req_lock_001')
    expect(problem.retryAfterSeconds).toBe(900)
  })
})
