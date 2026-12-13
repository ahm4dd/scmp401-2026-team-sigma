export const BCRYPT_COST = 12
export const MAX_PASSWORD_UTF8_BYTES = 72
export const PASSWORD_HISTORY_LIMIT = 5

export const TOTP_DIGITS = 6
export const TOTP_STEP_SECONDS = 30
export const TOTP_WINDOW_STEPS = 1
export const TOTP_REPLAY_TTL_SECONDS = 90
/** Issuer shown in authenticator apps for a provisioned TOTP factor (#124). */
export const TOTP_ISSUER = 'Team SIGMA'

export const MAX_FAILED_LOGIN_ATTEMPTS = 3
export const FAILED_LOGIN_WINDOW_MS = 5 * 60 * 1000
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000

export const SESSION_IDLE_TTL_SECONDS = 15 * 60
export const SESSION_ABSOLUTE_TTL_SECONDS = 8 * 60 * 60
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60
export const STEP_UP_TTL_SECONDS = 5 * 60

export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000
export const RESET_TOKEN_TTL_MINUTES = 15
export const MAX_RECOVERY_FAILED_ATTEMPTS = 3
export const MFA_RECOVERY_COOLDOWN_MS = 24 * 60 * 60 * 1000
export const MFA_RECOVERY_DAILY_OUTBOUND_CAP = '200.0000'
export const DEFAULT_CURRENCY = 'USD'

export const SESSION_COOKIE_NAME = 'sigma_session'
export const CSRF_COOKIE_NAME = 'sigma_csrf'
export const CSRF_HEADER_NAME = 'x-csrf-token'
export const STEP_UP_HEADER_NAME = 'x-step-up-token'

export const RECOVERY_PURPOSE = {
  PASSWORD_RESET: 'PASSWORD_RESET',
  STAFF_KYC_MFA_RECOVERY: 'STAFF_KYC_MFA_RECOVERY',
} as const

export type RecoveryPurposeValue = (typeof RECOVERY_PURPOSE)[keyof typeof RECOVERY_PURPOSE]

export const UserAuthStatus = {
  ACTIVE: 'ACTIVE',
  LOCKED: 'LOCKED',
  FROZEN: 'FROZEN',
} as const

export type UserAuthStatusValue = (typeof UserAuthStatus)[keyof typeof UserAuthStatus]
