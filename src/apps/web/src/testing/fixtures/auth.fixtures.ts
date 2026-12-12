import type { components } from '@workspace/api-types'

type AuthUserProfile = components['schemas']['AuthUserProfile']
type AuthSessionResponse = components['schemas']['AuthSessionResponse']
type CurrentUserResponse = components['schemas']['CurrentUserResponse']
type LoginChallengeResponse = components['schemas']['LoginChallengeResponse']
type ErrorCode = components['schemas']['ErrorCode']
type ProblemDetails = components['schemas']['ProblemDetails']
type ValidationIssue = components['schemas']['ValidationIssue']

export const SEEDED_USERS = {
  alice: {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'alice@sigma.local',
    fullName: 'Alice Carter',
    phoneNumber: '+1-555-0101',
    role: 'CUSTOMER',
    authStatus: 'ACTIVE',
    mfaEnabled: true,
    kycVerified: true,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  bob: {
    userId: '22222222-2222-4222-8222-222222222222',
    email: 'bob@sigma.local',
    fullName: 'Bob Mercer',
    phoneNumber: '+1-555-0102',
    role: 'CUSTOMER',
    authStatus: 'ACTIVE',
    mfaEnabled: true,
    kycVerified: true,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  elena: {
    userId: '33333333-3333-4333-8333-333333333333',
    email: 'auditor@sigma.local',
    fullName: 'Elena Vance',
    phoneNumber: '+1-555-0103',
    role: 'ADMIN_AUDITOR',
    authStatus: 'ACTIVE',
    mfaEnabled: true,
    kycVerified: true,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  marcus: {
    userId: '44444444-4444-4444-8444-444444444444',
    email: 'staff@sigma.local',
    fullName: 'Marcus Holloway',
    phoneNumber: '+1-555-0104',
    role: 'BANK_STAFF',
    authStatus: 'ACTIVE',
    mfaEnabled: true,
    kycVerified: true,
    lockedUntil: null,
    recoveryCooldownUntil: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
} as const satisfies Record<string, AuthUserProfile>

export function createCurrentUserResponse(user: AuthUserProfile): CurrentUserResponse {
  return {
    user,
    sessionIdleExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    sessionAbsoluteExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  }
}

export function createAuthSessionResponse(user: AuthUserProfile): AuthSessionResponse {
  return {
    mfaRequired: false,
    ...createCurrentUserResponse(user),
  }
}

export function createLoginChallengeResponse(
  overrides?: Partial<LoginChallengeResponse>,
): LoginChallengeResponse {
  return {
    mfaRequired: true,
    challengeToken: 'mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
    challengeExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    ...overrides,
  }
}

export function createProblemDetails(params: {
  readonly status: number
  readonly title: string
  readonly errorCode: ErrorCode
  readonly detail: string
  readonly instance: string
  readonly requestId?: string
  readonly errors?: ValidationIssue[]
}): ProblemDetails {
  const base: ProblemDetails = {
    type: `https://bank.sigma.local/problems/${params.errorCode}`,
    title: params.title,
    status: params.status,
    detail: params.detail,
    instance: params.instance,
    errorCode: params.errorCode,
    requestId: params.requestId ?? 'req_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
    timestamp: '2026-12-10T18:30:00.000Z',
  }

  return params.errors ? { ...base, errors: params.errors } : base
}
