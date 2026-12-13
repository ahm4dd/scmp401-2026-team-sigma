import {
  FAILED_LOGIN_WINDOW_MS,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'

import type { UserAuthStatusValue } from '@/modules/auth/domain/auth.constants.js'

export interface LoginLockoutState {
  readonly authStatus: UserAuthStatusValue
  readonly failedLoginCount: number
  readonly firstFailedLoginAt: Date | null
  readonly lockedUntil: Date | null
}

export type LoginGateDecision =
  | { readonly status: 'ALLOW' }
  | { readonly status: 'AUTO_UNLOCK' }
  | { readonly status: 'FROZEN' }
  | { readonly status: 'LOCKED'; readonly retryAfterSeconds: number }

export interface FailedAuthAttemptOutcome {
  readonly authStatus: UserAuthStatusValue
  readonly failedLoginCount: number
  readonly firstFailedLoginAt: Date
  readonly lockedUntil: Date | null
  readonly triggeredLockout: boolean
  readonly retryAfterSeconds: number | null
}

/**
 * Evaluates whether a user's `authStatus` allows authentication at `now` (SR-1.2, SR-1.5, UC-01).
 * A `LOCKED` user whose 15-minute `lockedUntil` has elapsed auto-unlocks.
 */
export function evaluateLoginGate(state: LoginLockoutState, now: Date): LoginGateDecision {
  if (state.authStatus === UserAuthStatus.FROZEN) {
    return { status: 'FROZEN' }
  }

  if (state.authStatus === UserAuthStatus.LOCKED) {
    if (state.lockedUntil !== null && state.lockedUntil.getTime() > now.getTime()) {
      const remainingMs = state.lockedUntil.getTime() - now.getTime()
      return {
        status: 'LOCKED',
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      }
    }
    return { status: 'AUTO_UNLOCK' }
  }

  return { status: 'ALLOW' }
}

/**
 * Applies a failed password or TOTP attempt against the 3-failures-in-5-minutes window (SR-1.2).
 */
export function applyFailedAuthAttempt(
  state: LoginLockoutState,
  now: Date,
): FailedAuthAttemptOutcome {
  const nowMs = now.getTime()
  const windowExpired =
    state.firstFailedLoginAt === null ||
    nowMs - state.firstFailedLoginAt.getTime() > FAILED_LOGIN_WINDOW_MS

  const firstFailedLoginAt = windowExpired ? now : state.firstFailedLoginAt
  const failedLoginCount = windowExpired ? 1 : state.failedLoginCount + 1

  if (failedLoginCount >= MAX_FAILED_LOGIN_ATTEMPTS) {
    const lockedUntil = new Date(nowMs + LOCKOUT_DURATION_MS)
    return {
      authStatus: UserAuthStatus.LOCKED,
      failedLoginCount,
      firstFailedLoginAt,
      lockedUntil,
      triggeredLockout: true,
      retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
    }
  }

  return {
    authStatus: UserAuthStatus.ACTIVE,
    failedLoginCount,
    firstFailedLoginAt,
    lockedUntil: null,
    triggeredLockout: false,
    retryAfterSeconds: null,
  }
}
