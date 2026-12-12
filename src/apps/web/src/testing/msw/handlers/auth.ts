import { HttpResponse, http } from 'msw'

import {
  SEEDED_USERS,
  createAuthSessionResponse,
  createCurrentUserResponse,
  createLoginChallengeResponse,
  createProblemDetails,
} from '@/testing/fixtures/auth.fixtures.js'

import type { components } from '@workspace/api-types'

type AuthUserProfile = components['schemas']['AuthUserProfile']

export function createUnauthenticatedMeHandler() {
  return http.get('*/api/v1/auth/me', () =>
    HttpResponse.json<components['schemas']['ProblemDetails']>(
      createProblemDetails({
        status: 401,
        title: 'Unauthorized',
        errorCode: 'ERR_UNAUTHORIZED_ACCESS',
        detail: 'Session is missing, expired, or has been revoked.',
        instance: '/api/v1/auth/me',
        requestId: 'req_auth_unauth_01',
      }),
      { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
    ),
  )
}

export function createAuthenticatedMeHandler(user: AuthUserProfile = SEEDED_USERS.alice) {
  return http.get('*/api/v1/auth/me', () =>
    HttpResponse.json<components['schemas']['CurrentUserResponse']>(
      createCurrentUserResponse(user),
      { status: 200 },
    ),
  )
}

export const defaultAuthHandlers = [
  createUnauthenticatedMeHandler(),
  http.post('*/api/v1/auth/login', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['LoginRequest']
    if (body.totpCode) {
      return HttpResponse.json<components['schemas']['LoginResponse']>(
        createAuthSessionResponse(SEEDED_USERS.alice),
        { status: 200 },
      )
    }
    return HttpResponse.json<components['schemas']['LoginResponse']>(
      createLoginChallengeResponse(),
      { status: 200 },
    )
  }),
  http.post('*/api/v1/auth/mfa/verify', () =>
    HttpResponse.json<components['schemas']['AuthSessionResponse']>(
      createAuthSessionResponse(SEEDED_USERS.alice),
      { status: 200 },
    ),
  ),
  http.post('*/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
  http.post('*/api/v1/auth/recover/password/request', () =>
    HttpResponse.json<components['schemas']['PasswordRecoveryRequestedResponse']>(
      {
        accepted: true,
        message: 'If an eligible account exists, a single-use recovery token has been dispatched.',
        tokenTtlMinutes: 15,
      },
      { status: 202 },
    ),
  ),
  http.post('*/api/v1/auth/recover/password/confirm', () =>
    HttpResponse.json<components['schemas']['PasswordRecoveryConfirmResponse']>(
      {
        status: 'PASSWORD_RESET_COMPLETED',
        sessionsRevoked: true,
        completedAt: '2026-12-10T18:32:00.000Z',
      },
      { status: 200 },
    ),
  ),
  http.post('*/api/v1/auth/recover/mfa', () =>
    HttpResponse.json<components['schemas']['MfaRecoveryResponse']>(
      {
        status: 'MFA_RECOVERY_COMPLETED',
        sessionsRevoked: true,
        recoveryCooldownUntil: '2026-12-11T18:32:00.000Z',
        dailyOutboundCap: '200.0000',
        currency: 'USD',
        completedAt: '2026-12-10T18:32:00.000Z',
        totpProvisioningUri:
          'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30',
      },
      { status: 200 },
    ),
  ),
]
