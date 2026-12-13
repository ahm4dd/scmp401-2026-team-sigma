import {
  MAX_RECOVERY_FAILED_ATTEMPTS,
  MFA_RECOVERY_COOLDOWN_MS,
  UserAuthStatus,
} from '@/modules/auth/domain/auth.constants.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { UserAuthStatusValue } from '@/modules/auth/domain/auth.constants.js'

export interface RecoveryTokenState {
  readonly usedAt: Date | null
  readonly expiresAt: Date
  readonly failedAttempts: number
}

/**
 * UC-08 2a: recovery aborts on MORE than 3 failed attempts. Three failures are tolerated and
 * the 4th is the one that exhausts the limit (`#150`).
 */
export function hasExceededRecoveryFailures(failedCount: number): boolean {
  return failedCount > MAX_RECOVERY_FAILED_ATTEMPTS
}

/**
 * Enforces UC-08 preconditions: FROZEN accounts require staff unfreeze (SR-1.5),
 * and users exceeding 3 failed recovery attempts are blocked (`ERR_RECOVERY_TOKEN_INVALID`).
 */
export function assertRecoveryEligible(
  authStatus: UserAuthStatusValue,
  failedRecoveryCount: number,
): void {
  if (authStatus === UserAuthStatus.FROZEN) {
    throw new DomainError(ErrorCode.ERR_ACCOUNT_FROZEN)
  }
  if (hasExceededRecoveryFailures(failedRecoveryCount)) {
    throw new DomainError(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
  }
}

export function isRecoveryTokenUsable(token: RecoveryTokenState, now: Date): boolean {
  if (token.usedAt !== null) {
    return false
  }
  if (token.expiresAt.getTime() <= now.getTime()) {
    return false
  }
  if (hasExceededRecoveryFailures(token.failedAttempts)) {
    return false
  }
  return true
}

export function computeCooldownExpiry(now: Date): Date {
  return new Date(now.getTime() + MFA_RECOVERY_COOLDOWN_MS)
}

export function isCooldownActive(cooldownUntil: Date | null, now: Date): boolean {
  return cooldownUntil !== null && cooldownUntil.getTime() > now.getTime()
}
