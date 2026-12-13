import { describe, expect, it } from 'vitest'

import {
  FAILED_LOGIN_WINDOW_MS,
  LOCKOUT_DURATION_MS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import {
  applyFailedAuthAttempt,
  evaluateLoginGate,
} from '@/modules/auth/domain/policies/lockout.policy.js'

describe('auth lockout policy (SR-1.2, SR-1.5, UC-01)', () => {
  const baseTime = new Date('2026-12-12T00:00:00.000Z')

  describe('evaluateLoginGate', () => {
    it('allows ACTIVE accounts', () => {
      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.ACTIVE,
            failedLoginCount: 0,
            firstFailedLoginAt: null,
            lockedUntil: null,
          },
          baseTime,
        ),
      ).toEqual({ status: 'ALLOW' })
    })

    it('rejects FROZEN accounts', () => {
      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.FROZEN,
            failedLoginCount: 0,
            firstFailedLoginAt: null,
            lockedUntil: null,
          },
          baseTime,
        ),
      ).toEqual({ status: 'FROZEN' })
    })

    it('rejects LOCKED accounts while lockedUntil is in the future with ceiling Retry-After', () => {
      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.LOCKED,
            failedLoginCount: 3,
            firstFailedLoginAt: baseTime,
            lockedUntil: new Date(baseTime.getTime() + 1),
          },
          baseTime,
        ),
      ).toEqual({ status: 'LOCKED', retryAfterSeconds: 1 })

      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.LOCKED,
            failedLoginCount: 3,
            firstFailedLoginAt: baseTime,
            lockedUntil: new Date(baseTime.getTime() + LOCKOUT_DURATION_MS),
          },
          baseTime,
        ),
      ).toEqual({ status: 'LOCKED', retryAfterSeconds: 900 })
    })

    it('auto-unlocks LOCKED accounts when lockedUntil equals or precedes now or is null', () => {
      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.LOCKED,
            failedLoginCount: 3,
            firstFailedLoginAt: baseTime,
            lockedUntil: baseTime,
          },
          baseTime,
        ),
      ).toEqual({ status: 'AUTO_UNLOCK' })

      expect(
        evaluateLoginGate(
          {
            authStatus: UserAuthStatus.LOCKED,
            failedLoginCount: 3,
            firstFailedLoginAt: baseTime,
            lockedUntil: null,
          },
          baseTime,
        ),
      ).toEqual({ status: 'AUTO_UNLOCK' })
    })
  })

  describe('applyFailedAuthAttempt', () => {
    it('starts a 5-minute window on first failure and locks on the 3rd failure inside 5 minutes', () => {
      const first = applyFailedAuthAttempt(
        {
          authStatus: UserAuthStatus.ACTIVE,
          failedLoginCount: 0,
          firstFailedLoginAt: null,
          lockedUntil: null,
        },
        baseTime,
      )
      expect(first).toEqual({
        authStatus: UserAuthStatus.ACTIVE,
        failedLoginCount: 1,
        firstFailedLoginAt: baseTime,
        lockedUntil: null,
        triggeredLockout: false,
        retryAfterSeconds: null,
      })

      const secondTime = new Date(baseTime.getTime() + 60_000)
      const second = applyFailedAuthAttempt(
        {
          authStatus: first.authStatus,
          failedLoginCount: first.failedLoginCount,
          firstFailedLoginAt: first.firstFailedLoginAt,
          lockedUntil: first.lockedUntil,
        },
        secondTime,
      )
      expect(second.failedLoginCount).toBe(2)
      expect(second.triggeredLockout).toBe(false)

      // Exact 5-minute boundary remains inside the window and locks on the 3rd attempt
      const boundaryTime = new Date(baseTime.getTime() + FAILED_LOGIN_WINDOW_MS)
      const third = applyFailedAuthAttempt(
        {
          authStatus: second.authStatus,
          failedLoginCount: second.failedLoginCount,
          firstFailedLoginAt: second.firstFailedLoginAt,
          lockedUntil: second.lockedUntil,
        },
        boundaryTime,
      )
      expect(third).toEqual({
        authStatus: UserAuthStatus.LOCKED,
        failedLoginCount: 3,
        firstFailedLoginAt: baseTime,
        lockedUntil: new Date(boundaryTime.getTime() + LOCKOUT_DURATION_MS),
        triggeredLockout: true,
        retryAfterSeconds: 900,
      })
    })

    it('resets the failure counter once the 5-minute window expires', () => {
      const expiredTime = new Date(baseTime.getTime() + FAILED_LOGIN_WINDOW_MS + 1)
      const result = applyFailedAuthAttempt(
        {
          authStatus: UserAuthStatus.ACTIVE,
          failedLoginCount: 2,
          firstFailedLoginAt: baseTime,
          lockedUntil: null,
        },
        expiredTime,
      )

      expect(result).toEqual({
        authStatus: UserAuthStatus.ACTIVE,
        failedLoginCount: 1,
        firstFailedLoginAt: expiredTime,
        lockedUntil: null,
        triggeredLockout: false,
        retryAfterSeconds: null,
      })
    })
  })
})
