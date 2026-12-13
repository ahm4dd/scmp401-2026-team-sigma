import { describe, expect, it } from 'vitest'

import { MFA_RECOVERY_COOLDOWN_MS, UserAuthStatus } from '@/modules/auth/domain/auth.constants.js'
import {
  assertRecoveryEligible,
  computeCooldownExpiry,
  hasExceededRecoveryFailures,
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

  it('tolerates 3 failed recovery attempts and rejects more than 3 with ERR_RECOVERY_TOKEN_INVALID (UC-08 2a)', () => {
    expect(() => assertRecoveryEligible(UserAuthStatus.ACTIVE, 4)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_TOKEN_INVALID }),
    )
    expect(() => assertRecoveryEligible(UserAuthStatus.ACTIVE, 3)).not.toThrow()
    expect(() => assertRecoveryEligible(UserAuthStatus.LOCKED, 2)).not.toThrow()
  })

  it('exceeds the recovery failure limit only above 3', () => {
    expect(hasExceededRecoveryFailures(3)).toBe(false)
    expect(hasExceededRecoveryFailures(4)).toBe(true)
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
      true,
    )
    expect(isRecoveryTokenUsable({ usedAt: null, expiresAt: future, failedAttempts: 4 }, now)).toBe(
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
