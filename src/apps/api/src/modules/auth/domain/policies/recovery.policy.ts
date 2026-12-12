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
  if (failedRecoveryCount >= MAX_RECOVERY_FAILED_ATTEMPTS) {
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
  if (token.failedAttempts >= MAX_RECOVERY_FAILED_ATTEMPTS) {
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
