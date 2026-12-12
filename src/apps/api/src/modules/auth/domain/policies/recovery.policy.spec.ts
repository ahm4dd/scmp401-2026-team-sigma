import { describe, expect, it } from 'vitest'

import { MFA_RECOVERY_COOLDOWN_MS, UserAuthStatus } from '@/modules/auth/domain/auth.constants.js'
import {
  assertRecoveryEligible,
  computeCooldownExpiry,
  isCooldownActive,
  isRecoveryTokenUsable,
} from '@/modules/auth/domain/policies/recovery.policy.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

describe('auth recovery policy (SR-1.3, SR-1.4, SR-1.5, UC-08)', () => {
  const now = new Date('2026-12-12T00:00:00.000Z')

  it('rejects FROZEN users with ERR_ACCOUNT_FROZEN', () => {
    expect(() => assertRecoveryEligible(UserAuthStatus.FROZEN, 0)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_FROZEN }),
    )
  })

  it('rejects users with >= 3 failed recovery attempts with ERR_RECOVERY_TOKEN_INVALID', () => {
    expect(() => assertRecoveryEligible(UserAuthStatus.ACTIVE, 3)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }),
    )
    expect(() => assertRecoveryEligible(UserAuthStatus.LOCKED, 2)).not.toThrow()
  })

  it('checks single-use, expiry, and attempt bounds on recovery tokens', () => {
    const future = new Date(now.getTime() + 60_000)

    expect(isRecoveryTokenUsable({ usedAt: null, expiresAt: future, failedAttempts: 0 }, now)).toBe(
      true,
    )
    expect(isRecoveryTokenUsable({ usedAt: null, expiresAt: future, failedAttempts: 2 }, now)).toBe(
      true,
    )
    expect(isRecoveryTokenUsable({ usedAt: now, expiresAt: future, failedAttempts: 0 }, now)).toBe(
      false,
    )
    expect(isRecoveryTokenUsable({ usedAt: null, expiresAt: now, failedAttempts: 0 }, now)).toBe(
      false,
    )
    expect(isRecoveryTokenUsable({ usedAt: null, expiresAt: future, failedAttempts: 3 }, now)).toBe(
      false,
    )
  })

  it('computes 24-hour MFA recovery cooldown expiry and active state', () => {
    const expiry = computeCooldownExpiry(now)
    expect(expiry).toEqual(new Date(now.getTime() + MFA_RECOVERY_COOLDOWN_MS))
    expect(isCooldownActive(expiry, now)).toBe(true)
    expect(isCooldownActive(expiry, expiry)).toBe(false)
    expect(isCooldownActive(null, now)).toBe(false)
  })
})
